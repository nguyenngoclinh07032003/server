// z (Zod): thư viện khai báo khuôn dữ liệu và kiểm tra dữ liệu đầu vào (sai khuôn -> 400).
import { z } from 'zod';
// env: biến môi trường (phí kiểm tra INSPECTION_FEE_VND, các khóa / URL của payOS...).
import { env } from '../../config/env.js';
// withTransaction: mở giao dịch DB (transaction): chạy xong thì COMMIT, lỗi giữa chừng thì ROLLBACK toàn bộ.
import { withTransaction } from '../../db/transaction.js';
// AppError: lỗi có mã HTTP + mã lỗi rõ ràng (vd. 409 ALREADY_PAID) để trả về app.
import { AppError } from '../../shared/utils/app-error.js';
// logger: ghi log có cấu trúc của backend.
import { logger } from '../../shared/utils/logger.js';
// Bộ công thức tính tiền / điểm (defaultFormulas) + hàm nhận biết lỗi "công thức chưa cài đặt".
import { formulas as defaultFormulas, isFormulaNotImplemented } from '../../shared/pricing/formulas.js';
// buildBill: ghép hóa đơn; bookingAmounts: tiền lúc đặt; effectiveRequestType: loại đơn để tính tiền; isCancelled: đơn đã hủy chưa.
import { buildBill, bookingAmounts, effectiveRequestType, isCancelled } from '../../shared/pricing/bill.js';
// notifier: ghi thông báo trong app (cùng transaction) và phát realtime sau khi commit.
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
// realtimeHub: phát sự kiện realtime (Socket.IO) để app / web tự tải lại dữ liệu.
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
// toId: đổi id sang số (nếu an toàn) để trả JSON gọn.
import { toId } from '../../shared/utils/format.js';
// Tầng repository của billing (mọi truy vấn DB nằm ở đó, service không viết SQL).
import { createBillingRepository } from './billing.repository.js';
// Client gọi API payOS (tạo / hỏi / hủy link thanh toán).
import { createPayosClient } from './payos-client.js';
// Tra tên ngân hàng từ mã BIN để app hiện ở màn QR.
import { bankNameOf } from './bank-names.js';
// Hàm ngày theo giờ Việt Nam: vnYmd = ngày hiện tại dạng YYYY-MM-DD, addDaysYmd = cộng thêm n ngày.
import { addDaysYmd, vnYmd } from '../../shared/utils/vn-date.js';
// Tính ngày bắt đầu / hết bảo hành khi nghiệm thu đạt (dùng chung với văn phòng lập biên bản).
import { warrantyOnAcceptance } from '../customer-requests/warranty-policy.js';
// Hàm kiểm tra dữ liệu bằng schema Zod, sai thì ném lỗi 400 VALIDATION_ERROR (đổi tên thành sharedParse).
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

// Logger con gắn nhãn "Billing" để lọc log của phần hóa đơn / thanh toán.
const log = logger.child('Billing');

// idSchema: id trên URL phải là số nguyên dương (z.coerce đổi chuỗi "12" thành số 12); id rác -> 400.
const idSchema = z.object({ id: z.coerce.number().int().positive() });
// App chỉ có 2 cách trả: tiền mặt hoặc chuyển khoản VietQR (appmobile/src/constants/data.js PAYMENT_METHODS).
// .strict(): body có trường lạ -> báo lỗi (không cho gửi thêm trường ngoài ý muốn).
const methodSchema = z.object({ method: z.enum(['CASH', 'BANK_TRANSFER']) }).strict();
// Văn phòng xác nhận tay.
const officeConfirmSchema = z.object({
  // method: văn phòng ghi nhận tiền mặt hay chuyển khoản.
  method: z.enum(['CASH', 'BANK_TRANSFER']),
  // note: ghi chú tùy chọn, tự cắt khoảng trắng, tối đa 500 ký tự.
  note: z.string().trim().max(500, 'Note must be at most 500 characters.').optional().nullable(),
}).strict();
// Payload webhook payOS (payos.vn/docs/du-lieu-tra-ve/webhook). Chữ ký đã kiểm ở route; giữ các trường khác (passthrough).
const payosWebhookSchema = z.object({
  // Phần ngoài: code ("00" = thành công), desc (mô tả), success (true / false); nullish = được phép thiếu.
  code: z.string().max(10).nullish(),
  desc: z.string().max(500).nullish(),
  success: z.boolean().nullish(),
  // data: chi tiết giao dịch ngân hàng (chính là phần được ký).
  data: z.object({
    // orderCode: mã đơn payOS = payment_id của hệ thống mình (số nguyên dương).
    orderCode: z.coerce.number().int().positive(),
    // amount: số tiền thực nhận (không âm).
    amount: z.coerce.number().nonnegative(),
    // description: nội dung chuyển khoản; reference: mã giao dịch ngân hàng (dùng để chống ghi trùng).
    description: z.string().max(500).nullish(),
    reference: z.string().max(100).nullish(),
    // transactionDateTime: thời điểm giao dịch; paymentLinkId: mã link payOS (đối chiếu đúng link mình đã tạo).
    transactionDateTime: z.string().max(40).nullish(),
    paymentLinkId: z.string().max(100).nullish(),
    // code: mã kết quả của riêng giao dịch; counterAccountBankName: ngân hàng của người chuyển (ghi vào ghi chú).
    code: z.string().max(10).nullish(),
    counterAccountBankName: z.string().max(200).nullish(),
    // passthrough: giữ các trường khác payOS gửi thêm, không báo lỗi.
  }).passthrough(),
  // signature: chữ ký HMAC của data (đã kiểm ở payments.routes.js).
  signature: z.string().max(200).nullish(),
}).passthrough();

/**
 * Nội dung chuyển khoản nhận được có đúng nội dung đã cấp cho link không (provider_payload.description).
 * So theo "từ": không phân biệt hoa thường, bỏ dấu câu; ngân hàng có thể thêm chữ trước / sau
 * (vd. "MBVCB.123456.HR12.CT tu ...") nhưng nội dung đã cấp phải đứng riêng, đủ ký tự (HR12 khác HR123).
 */
export function sameTransferContent(received, expected) {
  // norm: chuẩn hóa chuỗi: bỏ dấu tiếng Việt (tách dấu bằng NFD rồi xóa), viết hoa,
  // mọi cụm ký tự không phải chữ / số đổi thành 1 khoảng trắng, bỏ khoảng trắng hai đầu.
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ').trim();
  // want: nội dung đã cấp cho link, sau khi chuẩn hóa.
  const want = norm(expected);
  // Đúng khi want khác rỗng và nằm thành một "từ" riêng trong nội dung nhận được
  // (thêm khoảng trắng hai đầu để "HR12" không khớp nhầm với "HR123").
  return Boolean(want) && ` ${norm(received)} `.includes(` ${want} `);
}

// Đơn ở các trạng thái này mới có số tiền chốt để trả (app cho trả khi đang sửa hoặc đã xong).
// Như app (confirmPayment cho phép khi repairing / pending_review / done).
const PAYABLE_STATUSES = new Set(['READY_FOR_REPAIR', 'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'COMPLETED', 'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE']);

// Sửa xong -> khách kiểm tra máy rồi thanh toán -> văn phòng nghiệm thu.
// Các trạng thái "đã sửa xong, chờ tiền" (PENDING_REVIEW: đơn cũ trước khi có bước thanh toán).
export const AWAITING_PAYMENT_STATUSES = Object.freeze(['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW']);
// Công nợ (nhóm chốt 22/11/2026): đơn bắt đầu còn nợ thì hạn trả mặc định = ngày VN + số ngày này;
// văn phòng sửa được khi ghi nhắc nợ (module receivables).
export const RECEIVABLE_DUE_DAYS = 7;
// defaultDueDate: hạn trả nợ mặc định = hôm nay (giờ VN) + 7 ngày, dạng YYYY-MM-DD.
export const defaultDueDate = (now = new Date()) => addDaysYmd(vnYmd(now), RECEIVABLE_DUE_DAYS);
// Lý do ghi vào lịch sử đơn khi settleAfterWork đổi trạng thái theo số tiền đã trả.
const SETTLE_REASONS = {
  // Mỗi dòng: trạng thái mới -> câu lý do tiếng Việt hiện ở dòng thời gian của đơn.
  READY_FOR_ACCEPTANCE: 'Khách đã thanh toán đủ, chờ văn phòng nghiệm thu',
  PARTIALLY_PAID_RECEIVABLE: 'Khách đã thanh toán một phần, còn thiếu',
  PENDING_PAYMENT: 'Chờ khách kiểm tra thiết bị và thanh toán',
};

// parse: kiểm tra body bằng schema; input rỗng thì coi là {}; lỗi trỏ vào trường "body".
const parse = (schema, input, message) => sharedParse(schema, input ?? {}, message, 'body');
// money: đổi giá trị tiền (DB trả kiểu numeric dạng chuỗi) thành số; null / undefined -> 0.
const money = (v) => Number(v ?? 0);
// isoDate: Date -> chuỗi ngày YYYY-MM-DD.
const isoDate = (d) => d.toISOString().slice(0, 10);

// Lõi số còn nợ, dùng chung cho outstanding (một đơn) và outstandingMany (danh sách công nợ) — chỉ một đường tính.
// Tiền đã trả = tổng các khoản CONFIRMED; còn nợ = phải trả - đã trả (không âm).
// confirmedPaid: lọc khoản CONFIRMED rồi cộng dồn số tiền (khoản chờ / thất bại không tính).
const confirmedPaid = (payments) => payments.filter((p) => p.payment_status === 'CONFIRMED').reduce((s, p) => s + money(p.amount), 0);
// owed: gói { phải trả, đã trả, còn lại }; Math.max(0, ...) để khách trả dư thì còn lại = 0, không ra số âm.
const owed = (amountDue, paid) => ({ amount_due: amountDue, paid, remaining: Math.max(0, amountDue - paid) });

// Khoản do payOS xác nhận (webhook / tra soát): chuyển khoản trực tuyến có mã giao dịch "PAYOS-...".
// Văn phòng xác nhận chuyển khoản tay (không có mã payOS) KHÔNG tính: tiền chưa được cổng thanh toán đối chiếu.
const isPayosCredit = (p) => p.payment_status === 'CONFIRMED' && p.payment_method === 'BANK_TRANSFER'
  && p.payment_channel === 'ONLINE' && String(p.transaction_reference ?? '').startsWith('PAYOS-');
// Kênh của một khoản đã xác nhận (nhãn web): PAYOS | CASH | BANK_MANUAL.
const paymentKind = (p) => (p.payment_method === 'CASH' ? 'CASH'
  : String(p.transaction_reference ?? '').startsWith('PAYOS-') ? 'PAYOS' : 'BANK_MANUAL');
// Tình trạng nộp tiền mặt thợ thu (đợt bàn giao gần nhất của từng khoản); khoản "xấu" nhất quyết định cả đơn.
// Thứ hạng: số càng nhỏ càng "xấu" (REJECTED = bị từ chối là tệ nhất, CONFIRMED = văn phòng đã nhận là tốt nhất).
const HANDOVER_RANK = { REJECTED: 0, NOT_SUBMITTED: 1, SUBMITTED: 2, CONFIRMED: 3 };
// techCash: các khoản tiền mặt do thợ thu; trả về trạng thái nộp tiền "xấu" nhất trong số đó.
function handoverStatusOf(techCash) {
  // Thợ không thu khoản tiền mặt nào -> null (không có gì phải nộp).
  if (!techCash.length) return null;
  // Khoản chưa nằm trong đợt bàn giao nào = NOT_SUBMITTED; reduce giữ lại trạng thái có hạng thấp nhất,
  // bắt đầu so từ CONFIRMED (tốt nhất).
  return techCash.map((p) => p.handover_status ?? 'NOT_SUBMITTED')
    .reduce((worst, s) => (HANDOVER_RANK[s] < HANDOVER_RANK[worst] ? s : worst), 'CONFIRMED');
}
// vnDate: '2026-11-23' -> '23/11/2026' để ghi vào thông báo cho khách; rỗng -> ''.
const vnDate = (ymd) => (ymd ? String(ymd).slice(0, 10).split('-').reverse().join('/') : '');

// Kết quả xử lý giao dịch payOS có ghi tiền vào đơn (để đếm khi tra soát / quét định kỳ).
const PAYOS_CREDITED = new Set(['CONFIRMED', 'OVERPAID', 'PARTIAL', 'ALREADY_PAID_CREDITED', 'STALE_CODE_CREDITED']);
// Quét định kỳ link payOS còn chờ (webhook trễ / mất): link tạo cách đây 2 phút - 24 giờ, mỗi link hỏi lại
// tối đa 1 lần / 5 phút, mỗi lượt tối đa 10 link (giữ số lần gọi API payOS thấp).
export const PAYOS_RECONCILE = Object.freeze({
  // batch = 10 link / lượt; minAgeMs = 2 phút; maxAgeMs = 24 giờ; recheckMs = 5 phút (đơn vị mili giây).
  batch: 10, minAgeMs: 2 * 60 * 1000, maxAgeMs: 24 * 60 * 60 * 1000, recheckMs: 5 * 60 * 1000,
});

// Nghiệp vụ hóa đơn dùng chung trong transaction của module khác (hoàn thành đơn, hủy đơn...).
// notify: thông báo khi tự động nghiệm thu (test truyền bản giả).
export function createBillingOps(repo, {
  formulas = defaultFormulas, inspectionFee = env.INSPECTION_FEE_VND, notify = defaultNotifier,
} = {}) {
  // Hóa đơn từ báo giá đã duyệt; feeOwed = đơn hủy phải trả phí kiểm tra.
  const billWith = (request, quotations, feeOwed) => buildBill(formulas, { request, quotations, inspectionFee: feeOwed ? inspectionFee : 0 });

  const ops = {
    // Đơn hủy chỉ mất phí kiểm tra khi khách từ chối báo giá lúc thợ đã đến kiểm tra.
    // Khách tự hủy (chỉ được khi còn > 1 giờ tới giờ hẹn) hoặc từ chối báo giá trước khi thợ đi -> 0đ.
    async bill(request) {
      const quotations = await repo.listApprovedQuotations(request.request_id);
      const feeOwed = isCancelled(request) && await repo.hasRejectedOnSiteQuotation(request.request_id);
      return billWith(request, quotations, feeOwed);
    },

    // Tổng đã thanh toán (CONFIRMED), khoản chuyển khoản đang chờ (pending) và khoản tiền mặt khách BÁO đã trả
    // nhưng chưa có thợ / văn phòng xác nhận (cashClaim — chưa tính vào tiền đã trả).
    async paymentState(requestId) {
      const payments = await repo.listPayments(requestId);
      const paid = confirmedPaid(payments);
      const pending = payments.find((p) => p.payment_status === 'PENDING' && p.payment_method !== 'CASH') ?? null;
      const cashClaim = payments.find((p) => p.payment_status === 'PENDING' && p.payment_method === 'CASH') ?? null;
      return { payments, paid, pending, cashClaim };
    },

    // Ghi nhận tiền mặt ĐÃ NHẬN (thợ hoặc văn phòng xác nhận): có khoản khách báo đang chờ thì xác nhận khoản đó
    // (đúng số còn thiếu hiện tại), không thì ghi khoản mới. Không ghi 2 khoản cho cùng 1 lần trả.
    async collectCash(requestId, receiverId, note, now = new Date()) {
      // Khóa dòng service_request (FOR UPDATE) tránh 2 người xác nhận thu tiền mặt cùng lúc.
      const request = await repo.findRequest(requestId, { forUpdate: true });
      // Tính tổng hóa đơn hiện tại và tổng tiền đã CONFIRMED + khoản khách báo (cashClaim).
      const bill = await ops.bill(request);
      const { paid, cashClaim } = await ops.paymentState(requestId);
      // remaining: số tiền còn thiếu cần thu.
      const remaining = bill.amount_due - paid;
      if (remaining <= 0) {
        // Đơn đã đủ tiền từ trước -> hủy khoản khách báo đang chờ (nếu có) và trả về 0.
        if (cashClaim) await repo.updatePayment(cashClaim.payment_id, { payment_status: 'FAILED', notes: 'Huỷ: đơn đã đủ tiền' });
        return { amount: 0 };
      }
      if (cashClaim) {
        // Đã có khoản khách bấm "đã trả tiền mặt" -> nâng cấp chính khoản đó thành CONFIRMED (không tạo dòng trùng).
        await repo.updatePayment(cashClaim.payment_id, {
          payment_status: 'CONFIRMED', amount: remaining, paid_at: now, received_by: receiverId, notes: note,
        });
      } else {
        // Chưa có khoản chờ -> tạo mới bản ghi payment CASH CONFIRMED với receiverId là thợ hoặc văn phòng.
        await repo.insertPayment({
          request_id: requestId, amount: remaining, payment_method: 'CASH', payment_channel: 'DIRECT',
          payment_status: 'CONFIRMED', paid_at: now, recorded_by: receiverId, received_by: receiverId, notes: note,
        });
      }
      return { amount: remaining };
    },

    // Số tiền khách còn phải trả (0 = đã đủ hoặc không phải trả). Nhận đơn đã đọc đủ cột hóa đơn hoặc request_id.
    async outstanding(requestOrId) {
      const request = typeof requestOrId === 'object' ? requestOrId : await repo.findRequest(requestOrId);
      const bill = await ops.bill(request);
      const { paid } = await ops.paymentState(request.request_id);
      return owed(bill.amount_due, paid);
    },

    // Như outstanding cho nhiều đơn cùng lúc (danh sách công nợ): 3 truy vấn cho cả trang thay vì 2–3 truy vấn mỗi đơn.
    // Cùng lõi billWith / confirmedPaid / owed với outstanding, chỉ khác cách đọc dữ liệu. Đơn đã hủy (cần xét phí
    // kiểm tra) đi đường outstanding từng đơn. Trả Map request_id (chuỗi) -> { amount_due, paid, remaining }.
    async outstandingMany(requestIds) {
      const ids = [...new Set(requestIds.map(String))];
      const [requests, quotations, payments] = await Promise.all([
        repo.findRequests(ids), repo.listApprovedQuotationsFor(ids), repo.listConfirmedPaymentsFor(ids),
      ]);
      const group = (rows) => {
        const map = new Map();
        for (const r of rows) {
          const key = String(r.request_id);
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(r);
        }
        return map;
      };
      const quotesBy = group(quotations);
      const paymentsBy = group(payments);
      const result = new Map();
      for (const request of requests) {
        const key = String(request.request_id);
        if (isCancelled(request)) { result.set(key, await ops.outstanding(request)); continue; }
        const bill = billWith(request, quotesBy.get(key) ?? [], false);
        result.set(key, owed(bill.amount_due, confirmedPaid(paymentsBy.get(key) ?? [])));
      }
      return result;
    },

    // Đơn đã sửa xong: chốt trạng thái theo tiền đã trả. Gọi sau khi thợ hoàn thành và sau mỗi khoản thanh toán.
    //   trả đủ (hoặc 0đ) -> READY_FOR_ACCEPTANCE; trả một phần -> PARTIALLY_PAID_RECEIVABLE; chưa trả -> PENDING_PAYMENT.
    // Đơn chưa sửa xong (trả trước khi đang sửa) giữ nguyên trạng thái. Trả về trạng thái sau cùng.
    async settleAfterWork(requestId, byUserId = null) {
      const request = await repo.findRequest(requestId, { forUpdate: true });
      if (!request || !AWAITING_PAYMENT_STATUSES.includes(request.request_status)) return request?.request_status ?? null;
      const { paid, remaining } = await ops.outstanding(request);
      const next = remaining <= 0 ? 'READY_FOR_ACCEPTANCE' : paid > 0 ? 'PARTIALLY_PAID_RECEIVABLE' : 'PENDING_PAYMENT';
      // Bắt đầu còn nợ: ghi hạn trả mặc định một lần (không ghi đè hạn văn phòng đã sửa).
      if (remaining > 0 && !request.payment_due_date) {
        await repo.updateRequest(requestId, { payment_due_date: defaultDueDate() });
      }
      if (next !== request.request_status) {
        await repo.changeStatus({ requestId, from: request.request_status, to: next, changedBy: byUserId, reason: SETTLE_REASONS[next] });
        // App coi READY_FOR_ACCEPTANCE (sửa xong + trả đủ) là "Hoàn thành": cộng điểm ngay (bảo hành bắt đầu từ biên bản nghiệm thu PASSED).
        // onCompleted idempotent (không cộng điểm 2 lần) nên văn phòng nghiệm thu sau vẫn an toàn.
        if (next === 'READY_FOR_ACCEPTANCE' && typeof repo.hasPointTransaction === 'function') {
          await ops.onCompleted(requestId, byUserId);
        }
        // Đủ tiền và mọi khoản đều do payOS xác nhận -> tự động nghiệm thu, đóng đơn (trả COMPLETED cho nơi gọi).
        if (next === 'READY_FOR_ACCEPTANCE' && await ops.autoAcceptIfPaidOnline(request)) return 'COMPLETED';
      }
      return next;
    },

    // Đơn vừa được văn phòng nghiệm thu (app: officeApproveCompletion): trả lại ngày bảo hành nếu đã có, cộng điểm hoàn thành.
    // Chưa có công thức điểm -> vẫn hoàn thành đơn, chỉ bỏ qua cộng điểm (points_awarded = null).
    async onCompleted(requestId, byUserId) {
      const request = await repo.findRequest(requestId, { forUpdate: true });
      const out = { warranty_start_date: null, warranty_end_date: null, points_awarded: 0, points_pending_formula: false };
      const type = effectiveRequestType(request);
      // Ngày bảo hành ghi khi văn phòng lập biên bản nghiệm thu PASSED (office-records); ở đây chỉ trả lại nếu đã có.
      if (type === 'STANDARD' && request.warranty_start_date) {
        out.warranty_start_date = isoDate(new Date(request.warranty_start_date));
        out.warranty_end_date = request.warranty_end_date ? isoDate(new Date(request.warranty_end_date)) : null;
      }
      if (await repo.hasPointTransaction(requestId, 'ORDER_COMPLETED')) return out;
      try {
        const bill = await ops.bill(request);
        const points = formulas.pointsForCompletedOrder({ request_type: type, amount_due: bill.amount_due });
        if (!Number.isInteger(points) || points < 0) throw new Error('pointsForCompletedOrder must return an integer >= 0');
        if (points > 0) {
          await repo.insertPointTransaction({
            customer_id: request.customer_id, reason_type: 'ORDER_COMPLETED', points_delta: points,
            title: `Hoàn thành đơn ${request.request_code}`, request_id: requestId, created_by: byUserId,
          });
        }
        out.points_awarded = points;
      } catch (error) {
        if (!isFormulaNotImplemented(error)) throw error;
        out.points_awarded = null;
        out.points_pending_formula = true;
      }
      return out;
    },

    // Thợ thu tiền mặt khi bàn giao (app: completeJob(paid)). Bỏ qua nếu khách đã chọn VietQR.
    async recordCashByTechnician(requestId, technicianId, now = new Date()) {
      const request = await repo.findRequest(requestId, { forUpdate: true });
      if (request.preferred_payment_method === 'BANK_TRANSFER') {
        throw new AppError(409, 'CUSTOMER_PAYS_BY_QR', 'The customer chose VietQR bank transfer; the technician must not collect cash.');
      }
      return ops.collectCash(requestId, technicianId, 'Thợ thu tiền mặt khi bàn giao', now);
    },

    // Trả voucher về ví
    async releaseWalletVoucher(requestId) {
      const request = await repo.findRequest(requestId);
      if (!request?.customer_voucher_id) return false;
      const wallet = await repo.findWalletVoucher(request.customer_voucher_id, { forUpdate: true });
      if (!wallet || wallet.voucher_status !== 'USED' || String(wallet.used_request_id) !== String(requestId)) return false;
      await repo.updateWalletVoucher(wallet.customer_voucher_id, { voucher_status: 'AVAILABLE', used_at: null, used_request_id: null });
      return true;
    },

    // Voucher khách nhập lúc đặt (app: applyVoucher): mã trong ví của chính khách (AVAILABLE, chưa hết hạn)
    // hoặc mã công khai đang chạy (THO20, HRMSS10...). Trả { template, wallet|null }.
    async resolveBookingVoucher(customerId, rawCode, now = new Date()) {
      const code = String(rawCode).trim().toUpperCase();
      const wallet = await repo.findWalletVoucherByCode(code, { forUpdate: true });
      if (wallet) {
        if (String(wallet.customer_id) !== String(customerId)) throw new AppError(404, 'VOUCHER_NOT_FOUND', 'Voucher not found.');
        if (wallet.voucher_status !== 'AVAILABLE') throw new AppError(409, 'VOUCHER_NOT_AVAILABLE', 'Voucher has already been used or has expired.');
        if (wallet.expires_at && new Date(wallet.expires_at) <= now) throw new AppError(409, 'VOUCHER_EXPIRED', 'Voucher has expired.');
        const template = await repo.findVoucherTemplate({ voucher_id: wallet.voucher_id, is_active: true });
        if (!template) throw new AppError(409, 'VOUCHER_NOT_AVAILABLE', 'This voucher program has ended.');
        return { template, wallet };
      }
      const template = await repo.findVoucherTemplate({ voucher_code: code, voucher_source: 'PUBLIC', is_active: true });
      if (!template) throw new AppError(404, 'VOUCHER_NOT_FOUND', 'Voucher not found.');
      if ((template.valid_from && new Date(template.valid_from) > now) || (template.valid_to && new Date(template.valid_to) <= now)) {
        throw new AppError(409, 'VOUCHER_EXPIRED', 'Voucher is not valid at this time.');
      }
      return { template, wallet: null };
    },

    // Tiền lúc đặt đơn. Chưa có công thức: không dùng voucher -> vẫn đặt được, cột tiền để 0 (pricing_pending);
    // có voucher -> 501 (không thể áp voucher khi chưa có công thức).
    async bookingPricing(lines, voucherCode, customerId, now = new Date()) {
      const picked = voucherCode ? await ops.resolveBookingVoucher(customerId, voucherCode, now) : null;
      try {
        const amounts = bookingAmounts(formulas, lines, picked?.template ?? null);
        if (picked && !(amounts.voucher_discount_amount > 0)) {
          throw new AppError(409, 'VOUCHER_NOT_APPLICABLE', 'This request does not meet the conditions for this voucher.');
        }
        return { amounts, voucher: picked, pricing_pending: false };
      } catch (error) {
        if (!picked && isFormulaNotImplemented(error)) return { amounts: null, voucher: null, pricing_pending: true };
        throw error;
      }
    },

    async consumeWalletVoucher(wallet, requestId, now = new Date()) {
      await repo.updateWalletVoucher(wallet.customer_voucher_id, { voucher_status: 'USED', used_at: now, used_request_id: requestId });
    },

    // Nghiệm thu tự động (tài liệu nghiệm thu theo phương thức thanh toán 22/11/2026). Gọi khi đơn VỪA chuyển sang
    // READY_FOR_ACCEPTANCE (thợ đã sửa xong + khách trả đủ), trong cùng transaction và đã khóa dòng đơn.
    // Chỉ tự động khi MỌI khoản đã trả đều do payOS xác nhận (tiền đã về tài khoản công ty, cổng đã đối chiếu). Còn lại
    // để văn phòng nghiệm thu tay: có tiền mặt (kể cả trả hỗn hợp), văn phòng xác nhận chuyển khoản tay, đơn 0đ (không có
    // khoản nào), đơn đã có biên bản FAILED, hoặc DB thiếu tài khoản "Hệ thống" (seed.sql).
    // Làm giống văn phòng nghiệm thu tay: biên bản PASSED (người lập = Hệ thống, cách xác nhận PAYOS_AUTO), bắt đầu bảo hành
    // (warrantyOnAcceptance, cùng quy tắc với office-records), ghi duyệt kết quả lượt đến, đơn COMPLETED, cộng điểm
    // (idempotent), báo khách + thợ + văn phòng. Realtime dùng sự kiện sẵn có: request:status (đổi trạng thái) và
    // request:updated { request_id, type: 'ORDER_AUTO_COMPLETED' } (thông báo văn phòng gắn đơn). Trả { acceptance_id, warranty } hoặc null.
    async autoAcceptIfPaidOnline(request) {
      if (typeof repo.findSystemUserId !== 'function') return null; // repo giả của test cũ không có bước này
      const requestId = request.request_id;
      // Lấy tất cả khoản đã CONFIRMED; nếu không có khoản nào (đơn 0đ) hoặc có bất kỳ khoản không phải payOS (tiền mặt/CK tay) -> dừng, để văn phòng nghiệm thu tay.
      const confirmed = (await repo.listPayments(requestId)).filter((p) => p.payment_status === 'CONFIRMED');
      if (!confirmed.length || !confirmed.every(isPayosCredit)) return null;
      // Kiểm tra biên bản nghiệm thu hiện có; nếu từng có biên bản FAILED thì không tự nghiệm thu.
      const records = await repo.listAcceptances(requestId);
      if (records.some((r) => r.acceptance_outcome === 'FAILED')) return null;
      // Tìm user_id của tài khoản "system" (tài khoản bị khóa cứng, chỉ dùng ghi dấu thao tác tự động).
      const systemId = await repo.findSystemUserId();
      if (!systemId) {
        log.warn('Auto acceptance skipped: system account missing (run database/seed.sql)', { serviceRequestId: Number(requestId) });
        return null;
      }
      const at = new Date();
      const note = 'Tự động nghiệm thu: khách đã thanh toán đủ qua payOS (không có tiền mặt).';
      // Tái sử dụng biên bản PASSED nếu đã có, chưa có thì tạo mới với customer_confirmation_method = 'PAYOS_AUTO'.
      const record = records.find((r) => r.acceptance_outcome === 'PASSED') ?? await repo.insertAcceptance({
        request_id: requestId, recorded_by: systemId, acceptance_outcome: 'PASSED',
        customer_confirmation_method: 'PAYOS_AUTO', acceptance_date: at, notes: note,
      });
      // Tính ngày bắt đầu / hết hạn bảo hành điện tử theo service.warranty_days (cùng quy tắc với văn phòng) và lưu vào đơn.
      const warranty = warrantyOnAcceptance(request, { outcome: 'PASSED', acceptedAt: record.acceptance_date ?? at });
      if (warranty) await repo.updateRequest(requestId, warranty);
      // Ghi duyệt kết quả lượt sửa mới nhất (APPROVED) và chuyển trạng thái đơn từ READY_FOR_ACCEPTANCE -> COMPLETED.
      const visit = await repo.latestVisit(requestId);
      if (visit) {
        await repo.insertResultReview({ visit_id: visit.visit_id, reviewed_by: systemId, review_outcome: 'APPROVED',
          review_notes: note, reviewed_at: at });
      }
      await repo.changeStatus({ requestId, from: 'READY_FOR_ACCEPTANCE', to: 'COMPLETED', changedBy: systemId,
        reason: 'Tự động nghiệm thu: khách đã thanh toán đủ qua payOS' });
      // Gọi onCompleted để cộng điểm thưởng (an toàn gọi lại nhiều lần nhờ kiểm tra trùng ORDER_COMPLETED).
      await ops.onCompleted(requestId, systemId);

      const code = request.request_code;
      const warrantyText = warranty
        ? ` Bảo hành ${Number(request.warranty_days)} ngày, đến hết ${vnDate(warranty.warranty_end_date)}.`
        : '';
      const n = notify(repo.context);
      await n.requestCustomer(requestId, {
        type: 'REQUEST_COMPLETED', icon: '✅', title: `Đơn ${code} đã hoàn tất`,
        body: `HRMSS đã nhận đủ tiền qua payOS và tự động nghiệm thu đơn.${warrantyText} Cảm ơn bạn đã tin tưởng HRMSS!`,
      });
      const technicianId = visit ? await repo.technicianOfVisit(visit.visit_id) : null;
      if (technicianId) {
        await n.users([technicianId], {
          type: 'ACCEPTANCE_APPROVED', icon: '🎉', title: `Đơn ${code} đã hoàn thành`,
          body: 'Khách đã thanh toán đủ qua payOS, hệ thống tự động nghiệm thu. Ca sửa chữa đã hoàn tất!',
        }, requestId);
      }
      await n.permission('request.manage', {
        type: 'ORDER_AUTO_COMPLETED', icon: '✅', title: `Đơn ${code} tự động hoàn thành qua payOS`,
        body: 'Khách đã thanh toán đủ qua payOS; hệ thống đã lập biên bản nghiệm thu đạt' + (warranty ? ' và kích hoạt bảo hành.' : '.'),
      }, { requestId });
      log.operation('UPDATE', 'service_request', {
        action: 'auto_acceptance_payos', serviceRequestId: Number(requestId), acceptanceId: Number(record.acceptance_id),
      });
      return { acceptance_id: Number(record.acceptance_id), warranty };
    },

    // Tóm tắt thanh toán cho web văn phòng (nhãn danh sách đơn, hộp thoại nghiệm thu). Map request_id (chuỗi) ->
    //   channel: PAYOS | CASH | BANK_MANUAL | MIXED | null (chưa có khoản nào); paid_amount, remaining_amount, paid_in_full;
    //   cash_handover_status (tiền mặt THỢ thu): NOT_SUBMITTED | SUBMITTED | CONFIRMED | REJECTED | null (không có);
    //   cash_held_by_technician (số tiền mặt thợ thu chưa được duyệt nộp), handover_ids; auto_accepted (đã tự nghiệm thu payOS).
    async paymentSummaries(requestIds) {
      const ids = [...new Set(requestIds.map(String))];
      const out = new Map();
      if (!ids.length || typeof repo.confirmedPaymentsWithHandover !== 'function') return out;
      const owedBy = await ops.outstandingMany(ids);
      const rows = await repo.confirmedPaymentsWithHandover(ids);
      const autoIds = await repo.autoAcceptedRequestIds(ids);
      const byRequest = new Map();
      for (const row of rows) {
        const key = String(row.request_id);
        if (!byRequest.has(key)) byRequest.set(key, []);
        byRequest.get(key).push(row);
      }
      for (const id of ids) {
        const payments = byRequest.get(id) ?? [];
        const kinds = new Set(payments.map(paymentKind));
        const techCash = payments.filter((p) => p.payment_method === 'CASH' && p.receiver_role === 'TECHNICIAN');
        const owe = owedBy.get(id) ?? { amount_due: 0, paid: 0, remaining: 0 };
        out.set(id, {
          channel: kinds.size === 0 ? null : kinds.size > 1 ? 'MIXED' : [...kinds][0],
          paid_amount: owe.paid,
          remaining_amount: owe.remaining,
          paid_in_full: owe.amount_due > 0 && owe.remaining <= 0,
          cash_handover_status: handoverStatusOf(techCash),
          cash_held_by_technician: techCash.filter((p) => p.handover_status !== 'CONFIRMED').reduce((s, p) => s + money(p.amount), 0),
          handover_ids: [...new Set(techCash.map((p) => p.handover_id).filter((v) => v != null).map(Number))],
          auto_accepted: autoIds.has(id),
        });
      }
      return out;
    },
  };
  return ops;
}

export function createBillingService({
  transaction = withTransaction,
  repository = createBillingRepository,
  formulas = defaultFormulas,
  inspectionFee = env.INSPECTION_FEE_VND,
  notifier = defaultNotifier,
  realtime = realtimeHub,
  now = () => new Date(),
  // payOS nhận biết chuyển khoản: khóa kiểm chữ ký webhook (route payments.routes.js đọc từ đây), client gọi API
  // (test truyền client giả, không gọi mạng), URL quay về sau khi trả trên trang payOS, hạn link và tiền tố nội dung CK.
  payosChecksumKey = env.PAYOS_CHECKSUM_KEY,
  payos = createPayosClient({ clientId: env.PAYOS_CLIENT_ID, apiKey: env.PAYOS_API_KEY, checksumKey: payosChecksumKey,
    baseUrl: env.PAYOS_API_URL }),
  payosOptions = { returnUrl: env.PAYOS_RETURN_URL, cancelUrl: env.PAYOS_CANCEL_URL,
    linkTtlMinutes: env.PAYOS_LINK_TTL_MINUTES, descriptionPrefix: env.PAYOS_DESCRIPTION_PREFIX },
} = {}) {
  // Lần hỏi payOS gần nhất của từng link (quét định kỳ), trong bộ nhớ tiến trình.
  const payosCheckedAt = new Map();

  // Chống IDOR: đơn phải thuộc khách của phiên đăng nhập.
  async function ownRequest(repo, userId, rawId, { forUpdate = false } = {}) {
    const { id } = parse(idSchema, { id: rawId }, 'Invalid request ID.');
    const customer = await repo.findCustomerByUser(userId);
    const request = customer ? await repo.findRequest(id, { forUpdate }) : null;
    if (!request || String(request.customer_id) !== String(customer.customer_id)) {
      throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
    }
    return request;
  }

  // summary: tổng hợp đối tượng hóa đơn + trạng thái thanh toán (UNPAID/PENDING/PARTIALLY_PAID/PAID/NOTHING_TO_PAY) trả cho app/web.
  function summary(request, bill, state) {
    // due: tổng tiền phải trả từ bill; remaining: phần còn thiếu (không âm).
    const due = bill.amount_due;
    const remaining = Math.max(0, due - state.paid);
    // Xác định nhãn payment_status dựa trên due, remaining, state.paid và các khoản đang chờ.
    let status = 'UNPAID';
    if (due <= 0) status = 'NOTHING_TO_PAY';
    else if (remaining <= 0) status = 'PAID';
    // Đã trả một phần (kể cả đang có mã QR chờ phần còn lại) -> PARTIALLY_PAID để app lấy mã đúng số còn thiếu.
    else if (state.paid > 0) status = 'PARTIALLY_PAID';
    else if (state.pending || state.cashClaim) status = 'PENDING'; // chờ ngân hàng / chờ thợ xác nhận tiền mặt
    return {
      request_id: Number(request.request_id), request_code: request.request_code, request_status: request.request_status,
      payment_method: request.preferred_payment_method ?? null,
      bill, paid_amount: state.paid, remaining_amount: remaining, payment_status: status,
      // Khách đã bấm "đã trả tiền mặt", chờ thợ / văn phòng xác nhận đã nhận.
      cash_claim_pending: Boolean(state.cashClaim),
      // Khách chuyển dư: văn phòng hoàn lại phần này (hệ thống chưa có hoàn tiền tự động).
      overpaid_amount: due > 0 ? Math.max(0, state.paid - due) : 0,
      payments: state.payments.map((p) => ({
        payment_id: Number(p.payment_id), amount: money(p.amount), method: p.payment_method, channel: p.payment_channel,
        status: p.payment_status, paid_at: p.paid_at, created_at: p.created_at,
      })),
    };
  }

  // payable: kiểm tra đơn đã đến giai đoạn được phép thanh toán chưa (PAYABLE_STATUSES) và còn số tiền > 0 cần trả.
  async function payable(repo, request, ops) {
    if (!PAYABLE_STATUSES.has(request.request_status)) {
      throw new AppError(409, 'NOT_PAYABLE_YET', 'The request is not ready for payment yet (the quotation must be approved or the job completed).');
    }
    const bill = await ops.bill(request);
    const state = await ops.paymentState(request.request_id);
    const remaining = bill.amount_due - state.paid;
    if (bill.amount_due <= 0) throw new AppError(409, 'NOTHING_TO_PAY', 'Nothing to pay for this request.');
    if (remaining <= 0) throw new AppError(409, 'ALREADY_PAID', 'This request has already been paid in full.');
    return { bill, state, remaining };
  }

  // cancelPendingBankTransfer: hủy khoản chuyển khoản đang PENDING trong DB (payment + online_txn = FAILED) rồi gọi payOS hủy link.
  async function cancelPendingBankTransfer(repo, pendingPayment, notes) {
    if (!pendingPayment) return;
    await repo.updatePayment(pendingPayment.payment_id, { payment_status: 'FAILED', notes });
    const txn = await repo.findOnlineTxnByPayment(pendingPayment.payment_id);
    if (txn) await repo.updateOnlineTxn(txn.online_transaction_id, { transaction_status: 'FAILED' });
    await cancelPayosLink(txn, notes);
  }

  // Hủy link payOS của giao dịch bị bỏ. Lỗi mạng không chặn nghiệp vụ: nếu khách vẫn chuyển vào link cũ,
  // webhook ghi tiền vào đơn như "mã đã đóng" để văn phòng kiểm tra / hoàn tiền.
  async function cancelPayosLink(txn, reason) {
    if (!txn || txn.provider !== 'PAYOS' || !payos.configured) return;
    try {
      await payos.cancelPaymentLink(txn.provider_transaction_reference, reason);
    } catch {
      log.warn('Could not cancel the payOS payment link', { paymentId: Number(txn.payment_id) });
    }
  }

  return {
    payosChecksumKey,

    // GET /technician/jobs/:id/bill — thợ xem hóa đơn việc của mình (đang làm hoặc đã xong) để biết số tiền mặt cần thu.
    // Phân công bị hủy (trả việc / đổi thợ) không còn xem được. Không trả danh sách giao dịch chi tiết của khách.
    async getTechnicianBill(technicianId, rawAssignmentId) {
      const { id } = parse(idSchema, { id: rawAssignmentId }, 'Invalid job ID.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await repo.findAssignmentRequest(id);
        if (!job || String(job.technician_id) !== String(technicianId) || job.assignment_status === 'CANCELLED') {
          throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.');
        }
        const ops = createBillingOps(repo, { formulas, inspectionFee, notify: notifier });
        const request = await repo.findRequest(job.request_id);
        const { payments, ...rest } = summary(request, await ops.bill(request), await ops.paymentState(request.request_id));
        return { ...rest, assignment_id: Number(job.assignment_id), cash_to_collect: rest.payment_method === 'BANK_TRANSFER' ? 0 : rest.remaining_amount };
      });
    },

    // GET /customer/requests/:id/bill — hóa đơn chi tiết + tình trạng thanh toán (màn thanh toán của app).
    async getBill(userId, rawId) {
      return transaction(async (client) => {
        const repo = repository(client);
        const ops = createBillingOps(repo, { formulas, inspectionFee, notify: notifier });
        const request = await ownRequest(repo, userId, rawId);
        return summary(request, await ops.bill(request), await ops.paymentState(request.request_id));
      });
    },

    // GET /office/requests/:id/bill — văn phòng xem hóa đơn + lịch sử thanh toán của mọi đơn (SUC-097).
    // Thêm mã giao dịch, ghi chú, người ghi / người nhận tiền để đối soát (khách và thợ không thấy các trường này).
    // payment_summary: kênh trả (payOS / tiền mặt / hỗn hợp), tình trạng nộp tiền mặt của thợ, đã tự động nghiệm thu chưa.
    async getOfficeBill(rawId) {
      const { id } = parse(idSchema, { id: rawId }, 'Invalid request ID.');
      return officeBill(id);
    },

    // Danh sách đơn văn phòng: tóm tắt thanh toán cho một trang đơn (Map request_id chuỗi -> payment_summary).
    async paymentSummaries(requestIds) {
      return createBillingOps(repository(), { formulas, inspectionFee }).paymentSummaries(requestIds);
    },

    // PATCH /customer/requests/:id/payment-method — app switchToQRPayment (đổi tiền mặt <-> VietQR).
    async choosePaymentMethod(userId, rawId, input) {
      const { method } = parse(methodSchema, input, 'Invalid payment method.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const request = await ownRequest(repo, userId, rawId, { forUpdate: true });
        if (isCancelled(request)) throw new AppError(409, 'REQUEST_CLOSED', 'The request has been cancelled.');
        const ops = createBillingOps(repo, { formulas, inspectionFee, notify: notifier });
        const state = await ops.paymentState(request.request_id);
        // Đổi sang tiền mặt khi đang có giao dịch VietQR chờ: hủy giao dịch QR chưa thanh toán để thợ thu tiền mặt được.
        if (method === 'CASH' && state.pending) {
          await cancelPendingBankTransfer(repo, state.pending, 'Huỷ: khách đổi sang tiền mặt');
        }
        // Đổi sang chuyển khoản: bỏ khoản "khách báo đã trả tiền mặt" đang chờ (không còn thu tiền mặt).
        if (method === 'BANK_TRANSFER' && state.cashClaim) {
          await repo.updatePayment(state.cashClaim.payment_id, { payment_status: 'FAILED', notes: 'Huỷ: khách đổi sang chuyển khoản' });
        }
        await repo.updateRequest(request.request_id, { preferred_payment_method: method });
        return { request_id: Number(request.request_id), payment_method: method };
      });
      log.operation('UPDATE', 'service_request', { action: 'payment_method', serviceRequestId: result.request_id });
      return result;
    },

    // POST /customer/requests/:id/payments/vietqr — tạo (hoặc lấy lại) link chuyển khoản payOS đang chờ + ảnh VietQR.
    // payOS cấp tài khoản nhận + nội dung chuyển khoản cho từng link và tự nhận biết tiền về (webhook).
    // Giữ tên API và các trường cũ để app không phải sửa; thêm provider / qr_code / checkout_url / expires_at.
    async createVietQr(userId, rawId) {
      if (!payos.configured) {
        throw new AppError(503, 'PAYOS_NOT_CONFIGURED', 'Bank transfer is not configured (PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY).');
      }
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const ops = createBillingOps(repo, { formulas, inspectionFee, notify: notifier });
        const request = await ownRequest(repo, userId, rawId, { forUpdate: true });
        const { state, remaining } = await payable(repo, request, ops);
        // Khách chuyển sang trả bằng QR: bỏ khoản tiền mặt đang chờ xác nhận.
        if (state.cashClaim) {
          await repo.updatePayment(state.cashClaim.payment_id, { payment_status: 'FAILED', notes: 'Huỷ: khách trả bằng VietQR' });
        }
        // Lấy khoản chuyển khoản đang chờ (nếu có) và kiểm tra link payOS đã hết hạn hoặc bị lệch số tiền chưa.
        let payment = state.pending;
        let txn = payment ? await repo.findOnlineTxnByPayment(payment.payment_id) : null;
        const link = txn?.provider === 'PAYOS' ? txn.provider_payload : null;
        const expired = Boolean(link?.expiredAt) && Number(link.expiredAt) * 1000 <= now().getTime();
        if (payment && (money(payment.amount) !== remaining || !link || expired)) {
          // Số tiền đổi (vd. duyệt thêm báo giá), mã cũ thời SePay hoặc link hết hạn: hủy giao dịch cũ, tạo link mới đúng số tiền.
          const reason = money(payment.amount) !== remaining ? 'Huỷ: số tiền cần trả đã thay đổi' : 'Huỷ: tạo lại link payOS';
          await cancelPendingBankTransfer(repo, payment, reason);
          payment = null; txn = null;
        }
        // Nếu chưa có link hợp lệ -> tạo bản ghi payment PENDING, gọi payOS tạo Payment Link mới và lưu vào online_payment_transaction.
        if (!payment) {
          payment = await repo.insertPayment({
            request_id: request.request_id, amount: remaining, payment_method: 'BANK_TRANSFER', payment_channel: 'ONLINE',
            payment_status: 'PENDING', recorded_by: userId, notes: 'Chuyển khoản payOS từ app',
          });
          // orderCode = payment_id (duy nhất); webhook payOS trả lại đúng orderCode để tìm khoản thanh toán.
          const orderCode = Number(payment.payment_id);
          const ttl = Number(payosOptions.linkTtlMinutes || 0);
          // expiredAt: thời điểm hết hạn link theo giây Unix (null nếu không đặt TTL).
          const expiredAt = ttl > 0 ? Math.floor(now().getTime() / 1000) + ttl * 60 : null;
          // Gọi API payOS (POST /v2/payment-requests) lấy số tài khoản nhận, mã BIN, chuỗi VietQR và checkoutUrl.
          const data = await payos.createPaymentLink({
            orderCode, amount: remaining,
            // payOS giới hạn 9 ký tự với tài khoản không liên kết qua payOS: tiền tố ngắn + payment_id.
            description: `${payosOptions.descriptionPrefix ?? ''}${orderCode}`,
            returnUrl: payosOptions.returnUrl, cancelUrl: payosOptions.cancelUrl, expiredAt,
          });
          // Lưu giao dịch online kèm provider_payload vào DB để lần sau khách mở lại màn QR tái sử dụng ngay.
          txn = await repo.insertOnlineTxn({
            payment_id: payment.payment_id, request_id: request.request_id, provider: 'PAYOS',
            provider_transaction_reference: String(orderCode),
            requested_amount: remaining, transaction_status: 'INITIATED', initiated_at: now(),
            // Lưu đúng dữ liệu payOS trả về: mở lại màn QR không phải tạo link mới.
            provider_payload: {
              paymentLinkId: data.paymentLinkId, checkoutUrl: data.checkoutUrl ?? null, qrCode: data.qrCode ?? null,
              bin: data.bin, accountNumber: data.accountNumber, accountName: data.accountName ?? null,
              description: data.description, amount: Number(data.amount), expiredAt,
            },
          });
          // Ghi nhận phương thức ưu tiên của đơn là BANK_TRANSFER (chặn thợ thu tiền mặt nhầm).
          await repo.updateRequest(request.request_id, { preferred_payment_method: 'BANK_TRANSFER' });
        }
        // Trích dữ liệu link payOS (p) và số tiền cần trả (amount) để ghép URL ảnh VietQR + thông tin chuyển khoản trả cho app.
        const p = txn.provider_payload;
        const amount = money(payment.amount);
        return {
          payment_id: Number(payment.payment_id), amount, provider: 'PAYOS',
          bank_bin: p.bin, bank_name: bankNameOf(p.bin), account_no: p.accountNumber, account_name: p.accountName || null,
          // Nội dung chuyển khoản do payOS cấp: khách phải giữ nguyên để payOS nhận biết giao dịch.
          transfer_content: p.description,
          // Ảnh QR chuẩn VietQR (napas247) do img.vietqr.io sinh từ tài khoản + nội dung payOS cấp.
          // img.vietqr.io luôn trả SVG (kể cả đuôi .png) -> app hiển thị bằng SvgUri của react-native-svg, không dùng <Image>.
          // Đã chuyển một phần: cùng link, số tiền trên ảnh là phần còn thiếu (payOS nhận nhiều lần chuyển cho một link).
          qr_image_url: `https://img.vietqr.io/image/${p.bin}-${p.accountNumber}-compact2.png?amount=${amount}&addInfo=${encodeURIComponent(p.description)}`
            + (p.accountName ? `&accountName=${encodeURIComponent(p.accountName)}` : ''),
          qr_image_format: 'svg',
          // Chuỗi VietQR gốc của payOS (chỉ đúng khi còn phải trả đủ số tiền của link) và trang thanh toán của payOS.
          qr_code: amount === Number(p.amount) ? p.qrCode ?? null : null,
          checkout_url: p.checkoutUrl ?? null,
          // Mã link payOS (nằm sẵn trong checkout_url, không bí mật): văn phòng / Postman dùng để đối soát.
          payment_link_id: p.paymentLinkId ?? null,
          expires_at: p.expiredAt ? new Date(Number(p.expiredAt) * 1000).toISOString() : null,
        };
      });
      log.operation('CREATE', 'online_payment_transaction', { serviceRequestId: Number(rawId), paymentId: result.payment_id });
      return result;
    },

    // POST /customer/requests/:id/payments/confirm — app: nút "Tôi đã thanh toán tiền mặt".
    // Khách KHÔNG tự xác nhận được tiền: chỉ ghi 1 khoản tiền mặt CHỜ XÁC NHẬN (PENDING) và báo thợ; đơn chỉ tính là
    // đã trả khi thợ (POST /technician/jobs/:id/payments/confirm-cash) hoặc văn phòng xác nhận đã nhận tiền.
    // Chuyển khoản do payOS báo tiền về (webhook) hoặc văn phòng xác nhận tay.
    async confirmPayment(userId, rawId, input) {
      const { method } = parse(methodSchema, input, 'Invalid payment method.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const ops = createBillingOps(repo, { formulas, inspectionFee, notify: notifier });
        const request = await ownRequest(repo, userId, rawId, { forUpdate: true });
        const { state, remaining } = await payable(repo, request, ops);
        if (method === 'BANK_TRANSFER') {
          throw new AppError(409, 'BANK_TRANSFER_AUTO_CONFIRMED',
            'Bank transfers are confirmed automatically when the money arrives. Please wait a moment.');
        }
        // Khách báo đã trả tiền mặt khi trước đó lỡ tạo mã VietQR -> hủy giao dịch QR đang chờ để thợ xác nhận thu tiền mặt.
        if (state.pending) {
          await cancelPendingBankTransfer(repo, state.pending, 'Huỷ: khách đổi sang trả tiền mặt');
        }
        if (state.cashClaim) {
          // Bấm lại: chỉ cập nhật số tiền đang chờ cho đúng số còn thiếu hiện tại. Không tạo thông báo mới (tránh làm
          // phiền thợ) nhưng vẫn phát realtime để màn của thợ / văn phòng tải lại số tiền.
          await repo.updatePayment(state.cashClaim.payment_id, { amount: remaining });
          const updated = { request_id: toId(request.request_id), type: 'CASH_PAYMENT_CLAIMED' };
          realtime.toRequest(request.request_id, 'request:updated', updated, client);
          realtime.toOffice('request:updated', updated, client);
        } else {
          await repo.insertPayment({
            request_id: request.request_id, amount: remaining, payment_method: 'CASH', payment_channel: 'DIRECT',
            payment_status: 'PENDING', recorded_by: userId,
            notes: 'Khách báo đã trả tiền mặt trên app, chờ thợ / văn phòng xác nhận',
          });
          await notifier(client).requestPaymentTechnicians(request.request_id, {
            type: 'CASH_PAYMENT_CLAIMED', icon: '💵', title: `Khách báo đã trả tiền mặt · ${request.request_code}`,
            body: `Khách báo đã trả ${Math.round(remaining).toLocaleString('vi-VN')}đ. Mở việc và xác nhận nếu bạn đã nhận đủ tiền.`,
          });
        }
        if (request.preferred_payment_method !== 'CASH') await repo.updateRequest(request.request_id, { preferred_payment_method: 'CASH' });
        return freshSummary(repo, ops, request.request_id);
      });
      log.operation('UPDATE', 'payment', { action: 'cash_claim', serviceRequestId: result.request_id });
      return result;
    },

    // POST /technician/jobs/:id/payments/confirm-cash — thợ xác nhận ĐÃ NHẬN tiền mặt của khách (sau khi nộp biên bản,
    // hoặc khi khách bấm "đã trả tiền mặt"). id = assignment_id; chỉ thợ của việc (đang làm hoặc vừa xong) được xác nhận.
    async confirmCashByTechnician(technicianId, rawAssignmentId) {
      const { id } = parse(idSchema, { id: rawAssignmentId }, 'Invalid job ID.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await repo.findAssignmentRequest(id);
        if (!job || String(job.technician_id) !== String(technicianId) || job.assignment_status === 'CANCELLED') {
          throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.');
        }
        const ops = createBillingOps(repo, { formulas, inspectionFee, notify: notifier });
        const request = await repo.findRequest(job.request_id, { forUpdate: true });
        if (request.preferred_payment_method === 'BANK_TRANSFER') {
          throw new AppError(409, 'CUSTOMER_PAYS_BY_QR', 'The customer chose VietQR bank transfer; the technician must not collect cash.');
        }
        const { state } = await payable(repo, request, ops);
        if (state.pending) throw new AppError(409, 'PAYMENT_IN_PROGRESS', 'A bank transfer is awaiting confirmation.');
        const { amount } = await ops.collectCash(request.request_id, technicianId, 'Thợ xác nhận đã nhận tiền mặt');
        await notifier(client).requestCustomer(request.request_id, {
          type: 'PAYMENT_RECEIVED', icon: '💰', title: `Đã nhận thanh toán đơn ${request.request_code}`,
          body: `Thợ đã xác nhận nhận ${Math.round(amount).toLocaleString('vi-VN')}đ tiền mặt.`,
        });
        await ops.settleAfterWork(request.request_id, technicianId);
        const summaryOut = await freshSummary(repo, ops, request.request_id);
        return { ...summaryOut, assignment_id: Number(job.assignment_id), cash_collected: amount };
      });
      log.operation('UPDATE', 'payment', { action: 'technician_cash_confirm', serviceRequestId: result.request_id });
      return result;
    },

    // POST /payments/payos/webhook — payOS báo link thanh toán nhận được tiền (chữ ký HMAC đã kiểm ở route).
    // Luôn trả kết quả để payOS nhận 2XX; chỉ ghi nhận tiền khi: giao dịch thành công (code "00"), orderCode là link
    // payOS hệ thống đã tạo (cùng paymentLinkId), số tiền > 0, chưa xử lý giao dịch ngân hàng này (chống gửi lại).
    async handlePayosWebhook(input) {
      const body = parse(payosWebhookSchema, input, 'Invalid payOS payload.');
      const result = await transaction((client) => applyPayosTransaction(repository(client), client,
        { ...body.data, code: body.data.code ?? body.code }));
      log.operation('UPDATE', 'payment', { action: 'payos_' + result.result.toLowerCase(), paymentId: result.payment_id });
      return result;
    },

    // POST /office/requests/:id/payments/check-payos — văn phòng tra soát payOS khi khách báo đã chuyển mà đơn chưa đổi
    // (webhook trễ / mất): hỏi payOS các link của đơn, ghi nhận giao dịch chưa có như webhook (trùng mã thì bỏ qua),
    // đủ tiền thì tự động nghiệm thu như webhook. Trả kết quả từng link + hóa đơn văn phòng mới nhất.
    async officeCheckPayos(staffId, rawId) {
      const { id } = parse(idSchema, { id: rawId }, 'Invalid request ID.');
      const repo = repository();
      if (!await repo.findRequest(id)) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
      if (!payos.configured) throw new AppError(503, 'PAYOS_NOT_CONFIGURED', 'payOS is not configured.');
      const links = await repo.payosLinksOfRequest(id);
      const checked = [];
      for (const link of links) {
        try {
          checked.push(await syncPayosLink(link.payment_id, link.provider_payload));
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          checked.push({ payment_id: Number(link.payment_id), link_status: null, results: [], error: error.code });
        }
      }
      if (links.length && checked.every((c) => c.error)) {
        throw new AppError(502, 'PAYOS_UNAVAILABLE', 'The payment gateway is not reachable. Please try again.');
      }
      const credited = checked.reduce((n, c) => n + c.results.filter((r) => PAYOS_CREDITED.has(r)).length, 0);
      log.operation('UPDATE', 'payment', { action: 'office_check_payos', serviceRequestId: id });
      return { checked_links: checked.length, credited_transactions: credited, links: checked, bill: await officeBill(id) };
    },

    // Tác vụ định kỳ (scheduler): hỏi lại payOS các link còn chờ tiền tạo cách đây 2 phút - 24 giờ; mỗi link tối đa
    // 1 lần / 5 phút, mỗi lượt tối đa `limit` link. Trả số giao dịch vừa ghi nhận. payOS chưa cấu hình -> 0.
    async reconcilePendingPayos({ at = now(), limit = PAYOS_RECONCILE.batch } = {}) {
      if (!payos.configured) return 0;
      const t = at.getTime();
      const rows = await repository().pendingPayosLinks({
        createdAfter: new Date(t - PAYOS_RECONCILE.maxAgeMs), createdBefore: new Date(t - PAYOS_RECONCILE.minAgeMs), limit: limit * 5,
      });
      for (const [key, last] of payosCheckedAt) if (t - last > PAYOS_RECONCILE.maxAgeMs) payosCheckedAt.delete(key);
      let credited = 0;
      let checked = 0;
      for (const row of rows) {
        if (checked >= limit) break;
        const key = String(row.payment_id);
        if (t - (payosCheckedAt.get(key) ?? 0) < PAYOS_RECONCILE.recheckMs) continue;
        payosCheckedAt.set(key, t);
        checked += 1;
        try {
          const r = await syncPayosLink(row.payment_id, row.provider_payload);
          credited += r.results.filter((x) => PAYOS_CREDITED.has(x)).length;
        } catch (error) {
          log.warn('payOS reconcile failed', { paymentId: Number(row.payment_id), err: error });
        }
      }
      return credited;
    },

    // POST /office/requests/:id/payments/confirm — văn phòng đối soát tay (webhook lỗi, khách ghi sai nội dung, nộp tiền mặt).
    async officeConfirmPayment(staffId, rawId, input) {
      const data = parse(officeConfirmSchema, input, 'Invalid payment confirmation.');
      const { id } = parse(idSchema, { id: rawId }, 'Invalid request ID.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const ops = createBillingOps(repo, { formulas, inspectionFee, notify: notifier });
        const request = await repo.findRequest(id, { forUpdate: true });
        if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
        const { state, remaining } = await payable(repo, request, ops);
        const note = 'Văn phòng xác nhận' + (data.note ? ': ' + data.note : '');
        if (state.pending && data.method === 'BANK_TRANSFER') {
          await confirmTransfer(repo, client, state.pending, { reference: null, by: staffId, note,
            customerBody: 'Văn phòng HRMSS đã xác nhận nhận được tiền chuyển khoản của bạn.' });
        } else {
          if (state.pending) throw new AppError(409, 'PAYMENT_IN_PROGRESS', 'A bank transfer is awaiting confirmation.');
          if (data.method === 'CASH') {
            // Có khoản tiền mặt khách báo đang chờ thì xác nhận khoản đó (không ghi trùng).
            await ops.collectCash(request.request_id, staffId, note);
          } else {
            await repo.insertPayment({
              request_id: request.request_id, amount: remaining, payment_method: data.method,
              payment_channel: 'ONLINE', payment_status: 'CONFIRMED', paid_at: now(),
              recorded_by: staffId, received_by: staffId, notes: note,
            });
          }
          await notifier(client).requestCustomer(request.request_id, {
            type: 'PAYMENT_RECEIVED', icon: '💰', title: `Đã nhận thanh toán đơn ${request.request_code}`,
            body: 'Văn phòng HRMSS đã xác nhận thanh toán của bạn.',
          });
          await notifyTechniciansPaid(client, request);
          await ops.settleAfterWork(request.request_id, staffId);
        }
        return freshSummary(repo, ops, request.request_id);
      });
      log.operation('UPDATE', 'payment', { action: 'office_confirm', serviceRequestId: result.request_id });
      return result;
    },
  };

  // Ghi nhận MỘT giao dịch payOS báo đã nhận tiền, trong transaction của nơi gọi (webhook, văn phòng tra soát, quét
  // định kỳ). Chỉ ghi khi: giao dịch thành công (code "00"), orderCode là link payOS hệ thống đã tạo (cùng paymentLinkId),
  // số tiền > 0, chưa xử lý mã giao dịch ngân hàng này (chống trùng). Đủ tiền -> settleAfterWork (có thể tự động nghiệm thu).
  async function applyPayosTransaction(repo, client, tx) {
    if (tx.code !== '00') return { result: 'IGNORED_NOT_SUCCESS' };
    const paymentId = Number(tx.orderCode);
    const target = await repo.findPaymentById(paymentId);
    if (!target || target.payment_method !== 'BANK_TRANSFER') return { result: 'UNKNOWN_PAYMENT' };
    // orderCode phải là link payOS do hệ thống tạo cho đúng khoản này; paymentLinkId khác
    // (vd. webhook thử payOS gửi lúc đăng ký URL) -> bỏ qua, không ghi tiền.
    const link = await repo.findOnlineTxnByPayment(paymentId);
    if (!link || link.provider !== 'PAYOS' || String(link.provider_transaction_reference) !== String(paymentId)
      || (link.provider_payload?.paymentLinkId && link.provider_payload.paymentLinkId !== tx.paymentLinkId)) {
      return { result: 'UNKNOWN_PAYMENT' };
    }
    // Khóa đơn rồi mới khóa khoản thanh toán: cùng thứ tự với luồng tạo QR / xác nhận của khách và văn phòng (tránh deadlock).
    await repo.findRequest(target.request_id, { forUpdate: true });
    const payment = await repo.findPaymentById(paymentId, { forUpdate: true });
    // Mã giao dịch ngân hàng (reference) là duy nhất cho mỗi lần chuyển; thiếu thì ghép link + thời điểm + số tiền.
    const reference = `PAYOS-${tx.reference || `${tx.paymentLinkId}-${tx.transactionDateTime}-${tx.amount}`}`.slice(0, 100);
    // Kiểm tra trùng SAU khi giữ khóa: payOS gửi lại song song thì lượt sau chờ khóa và thấy dòng lượt trước đã commit.
    if (await repo.findPaymentByReference(reference)) return { result: 'DUPLICATE' };
    const received = Number(tx.amount);
    if (!(received > 0)) return { result: 'IGNORED_ZERO_AMOUNT', payment_id: paymentId };
    const vnd = (n) => Math.round(n).toLocaleString('vi-VN') + 'đ';
    const payosNote = (extra) => ['payOS', tx.reference ? 'ref ' + tx.reference : null, tx.counterAccountBankName, extra]
      .filter(Boolean).join(' · ');

    // Nội dung chuyển khoản phải đúng nội dung đã cấp cho link (đối chiếu provider_payload.description trong DB).
    // Khách sửa nội dung -> KHÔNG tự ghi nhận: giữ khoản chờ, lưu vết số tiền đã về (dòng FAILED + ghi chú, chống ghi trùng
    // theo mã giao dịch) để văn phòng đối soát sao kê rồi xác nhận tay (POST /office/requests/:id/payments/confirm).
    const expected = link.provider_payload?.description;
    if (expected && !sameTransferContent(tx.description, expected)) {
      await repo.insertPayment({
        request_id: payment.request_id, amount: received, payment_method: 'BANK_TRANSFER', payment_channel: 'ONLINE',
        payment_status: 'FAILED', transaction_reference: reference,
        notes: payosNote(`TIỀN ĐÃ VỀ nhưng nội dung CK "${String(tx.description ?? '').slice(0, 80)}" khác "${expected}"`
          + ' - văn phòng đối soát sao kê rồi xác nhận tay'),
      });
      log.warn('payOS transfer content differs from the payment link; held for manual review',
        { paymentId, serviceRequestId: Number(payment.request_id) });
      await notifier(client).requestCustomer(payment.request_id, {
        type: 'PAYMENT_REVIEW', icon: '⚠️', title: 'Nội dung chuyển khoản không đúng',
        body: `HRMSS đã nhận ${vnd(received)} nhưng nội dung chuyển khoản khác "${expected}". `
          + 'Văn phòng sẽ kiểm tra và xác nhận cho bạn.',
      });
      return { result: 'DESCRIPTION_MISMATCH', payment_id: paymentId, received_amount: received };
    }

    // Mã đã trả xong / mã cũ đã bị thay (FAILED): tiền vẫn về tài khoản -> GHI VÀO ĐƠN thành tiền dư để văn phòng hoàn,
    // không bỏ qua (trước đây trả ALREADY_PAID / PAYMENT_NOT_PENDING và tiền thật không có trong sổ).
    if (payment.payment_status !== 'PENDING') {
      const extra = await repo.insertPayment({
        request_id: payment.request_id, amount: received, payment_method: 'BANK_TRANSFER', payment_channel: 'ONLINE',
        payment_status: 'CONFIRMED', paid_at: now(), transaction_reference: reference,
        notes: payosNote(`chuyển vào link payOS #${paymentId} ${payment.payment_status === 'CONFIRMED' ? 'đã thanh toán' : 'đã huỷ'} - kiểm tra / hoàn tiền`),
      });
      log.warn('payOS transfer to a closed payment link; credited to the request', { paymentId, serviceRequestId: Number(payment.request_id) });
      await notifier(client).requestCustomer(payment.request_id, {
        type: 'PAYMENT_RECEIVED', icon: '💰', title: 'HRMSS đã nhận thêm tiền chuyển khoản',
        body: `HRMSS đã nhận ${vnd(received)}. Nếu bạn chuyển dư, văn phòng sẽ liên hệ hoàn lại.`,
      });
      await createBillingOps(repo, { formulas, inspectionFee, notify: notifier }).settleAfterWork(payment.request_id, null);
      return { result: payment.payment_status === 'CONFIRMED' ? 'ALREADY_PAID_CREDITED' : 'STALE_CODE_CREDITED', payment_id: paymentId,
        credited_payment_id: Number(extra.payment_id), received_amount: received };
    }

    const requested = money(payment.amount);
    // Chuyển thiếu (kể cả người khác cố tình chuyển ít với mã của khách): ghi khoản đã nhận thành DÒNG RIÊNG và GIỮ khoản
    // đang chờ với số còn thiếu -> cùng mã QR vẫn nhận được phần còn lại, tiền khách thật chuyển sau không bị bỏ qua.
    if (received < requested) {
      await repo.insertPayment({
        request_id: payment.request_id, amount: received, payment_method: 'BANK_TRANSFER', payment_channel: 'ONLINE',
        payment_status: 'CONFIRMED', paid_at: now(), transaction_reference: reference,
        notes: payosNote(`chuyển thiếu ${vnd(requested - received)} so với link payOS #${paymentId}`),
      });
      await repo.updatePayment(payment.payment_id, { amount: requested - received });
      const txn = await repo.findOnlineTxnByPayment(payment.payment_id);
      if (txn) await repo.updateOnlineTxn(txn.online_transaction_id, { requested_amount: requested - received });
      log.warn('payOS transfer below the requested amount', { paymentId, serviceRequestId: Number(payment.request_id) });
      await notifier(client).requestCustomer(payment.request_id, {
        type: 'PAYMENT_RECEIVED', icon: '💰', title: 'HRMSS đã nhận một phần tiền chuyển khoản',
        body: `HRMSS đã nhận ${vnd(received)}, còn thiếu ${vnd(requested - received)}. Mở đơn để quét mã thanh toán phần còn lại.`,
      });
      await createBillingOps(repo, { formulas, inspectionFee, notify: notifier }).settleAfterWork(payment.request_id, null);
      return { result: 'PARTIAL', payment_id: paymentId, received_amount: received, requested_amount: requested };
    }

    let outcome = 'CONFIRMED';
    let customerBody = 'HRMSS đã nhận được tiền chuyển khoản của bạn. Cảm ơn bạn!';
    if (received > requested) {
      outcome = 'OVERPAID';
      customerBody = `HRMSS đã nhận ${vnd(received)}, dư ${vnd(received - requested)} so với số cần trả. Văn phòng sẽ liên hệ hoàn lại phần dư.`;
      log.warn('payOS transfer above the requested amount', { paymentId, serviceRequestId: Number(payment.request_id) });
    }
    const note = payosNote(outcome === 'OVERPAID' ? 'chuyển dư ' + vnd(received - requested) + ' - cần hoàn' : null);
    await confirmTransfer(repo, client, payment, { reference, by: null, note, amount: received, customerBody });
    return { result: outcome, payment_id: paymentId, received_amount: received, requested_amount: requested };
  }

  // Hỏi payOS một link rồi ghi nhận từng giao dịch payOS báo đã nhận (mỗi giao dịch một transaction riêng, như webhook;
  // trùng mã giao dịch -> DUPLICATE). Dữ liệu lấy từ API payOS bằng khóa của hệ thống (server gọi server qua HTTPS).
  async function syncPayosLink(paymentId, payload) {
    const info = await payos.getPaymentLink(payload?.paymentLinkId ?? paymentId);
    const results = [];
    for (const t of Array.isArray(info?.transactions) ? info.transactions : []) {
      const r = await transaction((client) => applyPayosTransaction(repository(client), client, {
        orderCode: Number(paymentId), amount: Number(t.amount), description: t.description ?? null,
        reference: t.reference ?? null, transactionDateTime: t.transactionDateTime ?? null,
        paymentLinkId: info.id ?? payload?.paymentLinkId ?? null, counterAccountBankName: t.counterAccountBankName ?? null,
        code: '00',
      }));
      results.push(r.result);
      if (r.result !== 'DUPLICATE') {
        log.operation('UPDATE', 'payment', { action: 'payos_sync_' + r.result.toLowerCase(), paymentId: r.payment_id ?? Number(paymentId) });
      }
    }
    return { payment_id: Number(paymentId), link_status: info?.status ?? null, results };
  }

  // Ghi nhận khoản chuyển khoản đang chờ: payment CONFIRMED + giao dịch online SUCCESS + báo khách.
  async function confirmTransfer(repo, client, payment, { reference, by, note, customerBody, amount = null }) {
    const at = now();
    await repo.updatePayment(payment.payment_id, {
      payment_status: 'CONFIRMED', paid_at: at, notes: note,
      ...(amount != null ? { amount } : {}), // ghi đúng số tiền thực nhận (chuyển thiếu / dư)
      ...(reference ? { transaction_reference: reference } : {}),
      ...(by ? { received_by: by } : {}),
    });
    const txn = await repo.findOnlineTxnByPayment(payment.payment_id);
    if (txn) await repo.updateOnlineTxn(txn.online_transaction_id, { transaction_status: 'SUCCESS', confirmed_at: at });
    const request = await repo.findRequest(payment.request_id);
    await notifier(client).requestCustomer(payment.request_id, {
      type: 'PAYMENT_RECEIVED', icon: '💰', title: ('Đã nhận thanh toán đơn ' + (request?.request_code ?? '')).trim(), body: customerBody,
    });
    await notifyTechniciansPaid(client, request ?? { request_id: payment.request_id });
    await createBillingOps(repo, { formulas, inspectionFee, notify: notifier }).settleAfterWork(payment.request_id, by);
  }

  // Báo thợ (đang làm hoặc vừa nộp biên bản) là khách đã thanh toán, để màn chờ thanh toán của thợ tự cập nhật.
  async function notifyTechniciansPaid(client, request) {
    await notifier(client).requestPaymentTechnicians(request.request_id, {
      type: 'PAYMENT_RECEIVED', icon: '💰', title: ('Khách đã thanh toán đơn ' + (request.request_code ?? '')).trim(),
      body: 'HRMSS đã xác nhận khoản thanh toán của khách cho đơn này.',
    });
  }

  // Hóa đơn văn phòng (GET /office/requests/:id/bill, cũng trả sau khi tra soát payOS).
  async function officeBill(id) {
    return transaction(async (client) => {
      const repo = repository(client);
      const request = await repo.findRequest(id);
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
      const ops = createBillingOps(repo, { formulas, inspectionFee, notify: notifier });
      const state = await ops.paymentState(request.request_id);
      const out = summary(request, await ops.bill(request), state);
      const paymentSummary = (await ops.paymentSummaries([request.request_id])).get(String(request.request_id)) ?? null;
      return {
        ...out,
        payments: state.payments.map((p, i) => ({
          ...out.payments[i],
          transaction_reference: p.transaction_reference ?? null,
          notes: p.notes ?? null,
          recorded_by: toId(p.recorded_by),
          received_by: toId(p.received_by),
        })),
        payment_summary: paymentSummary,
      };
    });
  }

  // Tóm tắt thanh toán đọc lại sau khi ghi (trạng thái đơn có thể vừa đổi).
  async function freshSummary(repo, ops, requestId) {
    const request = await repo.findRequest(requestId);
    return summary(request, await ops.bill(request), await ops.paymentState(requestId));
  }
}
