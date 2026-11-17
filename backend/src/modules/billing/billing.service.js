import { z } from 'zod';
import { env } from '../../config/env.js';
import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { formulas as defaultFormulas, isFormulaNotImplemented } from '../../shared/pricing/formulas.js';
import { buildBill, bookingAmounts, effectiveRequestType, isCancelled } from '../../shared/pricing/bill.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
import { toId } from '../../shared/utils/format.js';
import { createBillingRepository } from './billing.repository.js';
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

const log = logger.child('Billing');

const idSchema = z.object({ id: z.coerce.number().int().positive() });
// App chỉ có 2 cách trả: tiền mặt hoặc chuyển khoản VietQR (appmobile/src/constants/data.js PAYMENT_METHODS).
const methodSchema = z.object({ method: z.enum(['CASH', 'BANK_TRANSFER']) }).strict();
// Văn phòng xác nhận tay.
const officeConfirmSchema = z.object({
  method: z.enum(['CASH', 'BANK_TRANSFER']),
  note: z.string().trim().max(500, 'Note must be at most 500 characters.').optional().nullable(),
}).strict();
// Payload webhook SePay (docs.sepay.vn/tich-hop-webhooks.html). Giữ các trường khác (passthrough).
const sepayPayloadSchema = z.object({
  id: z.union([z.number().int().positive(), z.string().regex(/^\d{1,20}$/)]),
  gateway: z.string().max(100).nullish(),
  accountNumber: z.union([z.string(), z.number()]).nullish(),
  code: z.string().max(100).nullish(),
  content: z.string().max(1000).nullish(),
  transferType: z.enum(['in', 'out']),
  transferAmount: z.coerce.number().nonnegative(),
  referenceCode: z.string().max(100).nullish(),
}).passthrough();

// Mã thanh toán in trong QR và nội dung chuyển khoản: HRMSS + payment_id (cấu hình tiền tố trên SePay).
export const PAYMENT_CODE_PREFIX = 'HRMSS';
const PAYMENT_CODE_RE = /HRMSS(\d{1,18})/;
// Lấy payment_id từ mã SePay nhận diện được hoặc từ nội dung chuyển khoản (ngân hàng có thể thêm chữ trước/sau, đổi hoa thường).
export function extractPaymentId(text) {
  const m = String(text ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').replace(/HRMSS (\d)/g, 'HRMSS$1').match(PAYMENT_CODE_RE);
  return m ? Number(m[1]) : null;
}

// Đơn ở các trạng thái này mới có số tiền chốt để trả (app cho trả khi đang sửa hoặc đã xong).
// Như app (confirmPayment cho phép khi repairing / pending_review / done).
const PAYABLE_STATUSES = new Set(['READY_FOR_REPAIR', 'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'COMPLETED', 'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE']);

// Sửa xong -> khách kiểm tra máy rồi thanh toán -> văn phòng nghiệm thu.
// Các trạng thái "đã sửa xong, chờ tiền" (PENDING_REVIEW: đơn cũ trước khi có bước thanh toán).
export const AWAITING_PAYMENT_STATUSES = Object.freeze(['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW']);
const SETTLE_REASONS = {
  READY_FOR_ACCEPTANCE: 'Khách đã thanh toán đủ, chờ văn phòng nghiệm thu',
  PARTIALLY_PAID_RECEIVABLE: 'Khách đã thanh toán một phần, còn thiếu',
  PENDING_PAYMENT: 'Chờ khách kiểm tra thiết bị và thanh toán',
};

const parse = (schema, input, message) => sharedParse(schema, input ?? {}, message, 'body');
const money = (v) => Number(v ?? 0);
const todayUtc = (now) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const isoDate = (d) => d.toISOString().slice(0, 10);

// Nghiệp vụ hóa đơn dùng chung trong transaction của module khác (hoàn thành đơn, hủy đơn...).
export function createBillingOps(repo, { formulas = defaultFormulas, inspectionFee = env.INSPECTION_FEE_VND } = {}) {
  const ops = {
    // Đơn hủy chỉ mất phí kiểm tra khi khách từ chối báo giá lúc thợ đã đến kiểm tra.
    // Khách tự hủy (chỉ được khi còn > 1 giờ tới giờ hẹn) hoặc từ chối báo giá trước khi thợ đi -> 0đ.
    async bill(request) {
      const quotations = await repo.listApprovedQuotations(request.request_id);
      const feeOwed = isCancelled(request) && await repo.hasRejectedOnSiteQuotation(request.request_id);
      return buildBill(formulas, { request, quotations, inspectionFee: feeOwed ? inspectionFee : 0 });
    },

    // Tổng đã thanh toán (CONFIRMED), khoản chuyển khoản đang chờ (pending) và khoản tiền mặt khách BÁO đã trả
    // nhưng chưa có thợ / văn phòng xác nhận (cashClaim — chưa tính vào tiền đã trả).
    async paymentState(requestId) {
      const payments = await repo.listPayments(requestId);
      const paid = payments.filter((p) => p.payment_status === 'CONFIRMED').reduce((s, p) => s + money(p.amount), 0);
      const pending = payments.find((p) => p.payment_status === 'PENDING' && p.payment_method !== 'CASH') ?? null;
      const cashClaim = payments.find((p) => p.payment_status === 'PENDING' && p.payment_method === 'CASH') ?? null;
      return { payments, paid, pending, cashClaim };
    },

    // Ghi nhận tiền mặt ĐÃ NHẬN (thợ hoặc văn phòng xác nhận): có khoản khách báo đang chờ thì xác nhận khoản đó
    // (đúng số còn thiếu hiện tại), không thì ghi khoản mới. Không ghi 2 khoản cho cùng 1 lần trả.
    async collectCash(requestId, receiverId, note, now = new Date()) {
      const request = await repo.findRequest(requestId, { forUpdate: true });
      const bill = await ops.bill(request);
      const { paid, cashClaim } = await ops.paymentState(requestId);
      const remaining = bill.amount_due - paid;
      if (remaining <= 0) {
        if (cashClaim) await repo.updatePayment(cashClaim.payment_id, { payment_status: 'FAILED', notes: 'Huỷ: đơn đã đủ tiền' });
        return { amount: 0 };
      }
      if (cashClaim) {
        await repo.updatePayment(cashClaim.payment_id, {
          payment_status: 'CONFIRMED', amount: remaining, paid_at: now, received_by: receiverId, notes: note,
        });
      } else {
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
      return { amount_due: bill.amount_due, paid, remaining: Math.max(0, bill.amount_due - paid) };
    },

    // Đơn đã sửa xong: chốt trạng thái theo tiền đã trả. Gọi sau khi thợ hoàn thành và sau mỗi khoản thanh toán.
    //   trả đủ (hoặc 0đ) -> READY_FOR_ACCEPTANCE; trả một phần -> PARTIALLY_PAID_RECEIVABLE; chưa trả -> PENDING_PAYMENT.
    // Đơn chưa sửa xong (trả trước khi đang sửa) giữ nguyên trạng thái. Trả về trạng thái sau cùng.
    async settleAfterWork(requestId, byUserId = null) {
      const request = await repo.findRequest(requestId, { forUpdate: true });
      if (!request || !AWAITING_PAYMENT_STATUSES.includes(request.request_status)) return request?.request_status ?? null;
      const { paid, remaining } = await ops.outstanding(request);
      const next = remaining <= 0 ? 'READY_FOR_ACCEPTANCE' : paid > 0 ? 'PARTIALLY_PAID_RECEIVABLE' : 'PENDING_PAYMENT';
      if (next !== request.request_status) {
        await repo.changeStatus({ requestId, from: request.request_status, to: next, changedBy: byUserId, reason: SETTLE_REASONS[next] });
        // App coi READY_FOR_ACCEPTANCE (sửa xong + trả đủ) là "Hoàn thành": cộng điểm + bắt đầu bảo hành ngay.
        // onCompleted idempotent (không cộng điểm 2 lần, giữ ngày bảo hành đã ghi) nên văn phòng nghiệm thu sau vẫn an toàn.
        if (next === 'READY_FOR_ACCEPTANCE' && typeof repo.hasPointTransaction === 'function') {
          await ops.onCompleted(requestId, byUserId);
        }
      }
      return next;
    },

    // Đơn vừa được văn phòng nghiệm thu (app: officeApproveCompletion): ghi ngày bảo hành theo số ngày chụp lúc đặt, cộng điểm hoàn thành.
    // Chưa có công thức điểm -> vẫn hoàn thành đơn, chỉ bỏ qua cộng điểm (points_awarded = null).
    async onCompleted(requestId, byUserId, now = new Date()) {
      const request = await repo.findRequest(requestId, { forUpdate: true });
      const out = { warranty_start_date: null, warranty_end_date: null, points_awarded: 0, points_pending_formula: false };
      const type = effectiveRequestType(request);
      if (type === 'STANDARD' && request.warranty_days && request.warranty_start_date) {
        out.warranty_start_date = isoDate(new Date(request.warranty_start_date));
        out.warranty_end_date = request.warranty_end_date ? isoDate(new Date(request.warranty_end_date)) : null;
      } else if (type === 'STANDARD' && request.warranty_days) {
        const start = todayUtc(now);
        const end = new Date(start.getTime() + Number(request.warranty_days) * 86_400_000);
        out.warranty_start_date = isoDate(start);
        out.warranty_end_date = isoDate(end);
        await repo.updateRequest(requestId, { warranty_start_date: out.warranty_start_date, warranty_end_date: out.warranty_end_date });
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
  vietqr = { bin: env.VIETQR_BANK_BIN, accountNo: env.VIETQR_ACCOUNT_NO, accountName: env.VIETQR_ACCOUNT_NAME },
  now = () => new Date(),
  // Khóa HMAC webhook SePay (route payments.routes.js đọc từ đây; test truyền khóa riêng).
  sepayWebhookSecret = env.SEPAY_WEBHOOK_SECRET,
} = {}) {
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

  function summary(request, bill, state) {
    const due = bill.amount_due;
    const remaining = Math.max(0, due - state.paid);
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

  async function cancelPendingBankTransfer(repo, pendingPayment, notes) {
    if (!pendingPayment) return;
    await repo.updatePayment(pendingPayment.payment_id, { payment_status: 'FAILED', notes });
    const txn = await repo.findOnlineTxnByPayment(pendingPayment.payment_id);
    if (txn) await repo.updateOnlineTxn(txn.online_transaction_id, { transaction_status: 'FAILED' });
  }

  return {
    sepayWebhookSecret,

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
        const ops = createBillingOps(repo, { formulas, inspectionFee });
        const request = await repo.findRequest(job.request_id);
        const { payments, ...rest } = summary(request, await ops.bill(request), await ops.paymentState(request.request_id));
        return { ...rest, assignment_id: Number(job.assignment_id), cash_to_collect: rest.payment_method === 'BANK_TRANSFER' ? 0 : rest.remaining_amount };
      });
    },

    // GET /customer/requests/:id/bill — hóa đơn chi tiết + tình trạng thanh toán (màn thanh toán của app).
    async getBill(userId, rawId) {
      return transaction(async (client) => {
        const repo = repository(client);
        const ops = createBillingOps(repo, { formulas, inspectionFee });
        const request = await ownRequest(repo, userId, rawId);
        return summary(request, await ops.bill(request), await ops.paymentState(request.request_id));
      });
    },

    // GET /office/requests/:id/bill — văn phòng xem hóa đơn + lịch sử thanh toán của mọi đơn (SUC-097).
    // Thêm mã giao dịch, ghi chú, người ghi / người nhận tiền để đối soát (khách và thợ không thấy các trường này).
    async getOfficeBill(rawId) {
      const { id } = parse(idSchema, { id: rawId }, 'Invalid request ID.');
      return transaction(async (client) => {
        const repo = repository(client);
        const request = await repo.findRequest(id);
        if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
        const ops = createBillingOps(repo, { formulas, inspectionFee });
        const state = await ops.paymentState(request.request_id);
        const out = summary(request, await ops.bill(request), state);
        return {
          ...out,
          payments: state.payments.map((p, i) => ({
            ...out.payments[i],
            transaction_reference: p.transaction_reference ?? null,
            notes: p.notes ?? null,
            recorded_by: toId(p.recorded_by),
            received_by: toId(p.received_by),
          })),
        };
      });
    },

    // PATCH /customer/requests/:id/payment-method — app switchToQRPayment (đổi tiền mặt <-> VietQR).
    async choosePaymentMethod(userId, rawId, input) {
      const { method } = parse(methodSchema, input, 'Invalid payment method.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const request = await ownRequest(repo, userId, rawId, { forUpdate: true });
        if (isCancelled(request)) throw new AppError(409, 'REQUEST_CLOSED', 'The request has been cancelled.');
        const ops = createBillingOps(repo, { formulas, inspectionFee });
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

    // POST /customer/requests/:id/payments/vietqr — tạo (hoặc lấy lại) giao dịch chuyển khoản đang chờ + nội dung QR.
    async createVietQr(userId, rawId) {
      if (!vietqr.bin || !vietqr.accountNo) {
        throw new AppError(503, 'VIETQR_NOT_CONFIGURED', 'The receiving bank account is not configured (VIETQR_BANK_BIN, VIETQR_ACCOUNT_NO).');
      }
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const ops = createBillingOps(repo, { formulas, inspectionFee });
        const request = await ownRequest(repo, userId, rawId, { forUpdate: true });
        const { state, remaining } = await payable(repo, request, ops);
        // Khách chuyển sang trả bằng QR: bỏ khoản tiền mặt đang chờ xác nhận.
        if (state.cashClaim) {
          await repo.updatePayment(state.cashClaim.payment_id, { payment_status: 'FAILED', notes: 'Huỷ: khách trả bằng VietQR' });
        }
        let payment = state.pending;
        let txn = payment ? await repo.findOnlineTxnByPayment(payment.payment_id) : null;
        if (payment && money(payment.amount) !== remaining) {
          // Số tiền đổi (vd. duyệt thêm báo giá): hủy giao dịch cũ, tạo giao dịch mới đúng số tiền.
          await repo.updatePayment(payment.payment_id, { payment_status: 'FAILED' });
          if (txn) await repo.updateOnlineTxn(txn.online_transaction_id, { transaction_status: 'FAILED' });
          payment = null; txn = null;
        }
        if (!payment) {
          payment = await repo.insertPayment({
            request_id: request.request_id, amount: remaining, payment_method: 'BANK_TRANSFER', payment_channel: 'ONLINE',
            payment_status: 'PENDING', recorded_by: userId, notes: 'Chuyển khoản VietQR từ app',
          });
          txn = await repo.insertOnlineTxn({
            payment_id: payment.payment_id, request_id: request.request_id, provider: 'VIETQR',
            // Mã thanh toán = nội dung chuyển khoản: tiền tố HRMSS + payment_id (khớp "Cấu hình mã thanh toán" trên SePay).
            provider_transaction_reference: `${PAYMENT_CODE_PREFIX}${payment.payment_id}`,
            requested_amount: remaining, transaction_status: 'INITIATED', initiated_at: now(),
          });
          await repo.updateRequest(request.request_id, { preferred_payment_method: 'BANK_TRANSFER' });
        }
        const content = txn.provider_transaction_reference;
        return {
          payment_id: Number(payment.payment_id), amount: money(payment.amount),
          bank_bin: vietqr.bin, account_no: vietqr.accountNo, account_name: vietqr.accountName || null,
          transfer_content: content,
          // Ảnh QR chuẩn VietQR (napas247) do img.vietqr.io sinh từ các trường trên.
          // img.vietqr.io luôn trả SVG (kể cả đuôi .png) -> app hiển thị bằng SvgUri của react-native-svg, không dùng <Image>.
          qr_image_url: `https://img.vietqr.io/image/${vietqr.bin}-${vietqr.accountNo}-compact2.png?amount=${money(payment.amount)}&addInfo=${encodeURIComponent(content)}`
            + (vietqr.accountName ? `&accountName=${encodeURIComponent(vietqr.accountName)}` : ''),
          qr_image_format: 'svg',
        };
      });
      log.operation('CREATE', 'online_payment_transaction', { serviceRequestId: Number(rawId), paymentId: result.payment_id });
      return result;
    },

    // POST /customer/requests/:id/payments/confirm — app: nút "Tôi đã thanh toán tiền mặt".
    // Khách KHÔNG tự xác nhận được tiền: chỉ ghi 1 khoản tiền mặt CHỜ XÁC NHẬN (PENDING) và báo thợ; đơn chỉ tính là
    // đã trả khi thợ (POST /technician/jobs/:id/payments/confirm-cash) hoặc văn phòng xác nhận đã nhận tiền.
    // Chuyển khoản do SePay báo tiền về (webhook) hoặc văn phòng xác nhận tay.
    async confirmPayment(userId, rawId, input) {
      const { method } = parse(methodSchema, input, 'Invalid payment method.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const ops = createBillingOps(repo, { formulas, inspectionFee });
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
        const ops = createBillingOps(repo, { formulas, inspectionFee });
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

    // POST /payments/sepay/webhook — SePay báo có giao dịch (chữ ký HMAC đã kiểm ở route).
    // Luôn trả kết quả để SePay nhận 200 {success:true}; chỉ ghi nhận tiền khi: tiền VÀO, đúng tài khoản nhận,
    // mã HRMSS<payment_id> khớp khoản đang chờ, đủ số tiền, chưa xử lý giao dịch SePay này (chống gửi lại).
    async handleSepayWebhook(input) {
      const tx = parse(sepayPayloadSchema, input, 'Invalid SePay payload.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        if (tx.transferType !== 'in') return { result: 'IGNORED_OUTGOING' };
        // Đã cấu hình tài khoản nhận thì giao dịch phải ghi rõ đúng tài khoản đó (thiếu accountNumber cũng bỏ qua).
        if (vietqr.accountNo && String(tx.accountNumber ?? '') !== String(vietqr.accountNo)) {
          return { result: 'IGNORED_OTHER_ACCOUNT' };
        }
        const reference = `SEPAY-${tx.id}`;
        const paymentId = extractPaymentId(tx.code) ?? extractPaymentId(tx.content);
        if (!paymentId) return { result: 'NO_PAYMENT_CODE' };
        const target = await repo.findPaymentById(paymentId);
        if (!target || target.payment_method !== 'BANK_TRANSFER') return { result: 'UNKNOWN_PAYMENT' };
        // Khóa đơn rồi mới khóa khoản thanh toán: cùng thứ tự với luồng tạo QR / xác nhận của khách và văn phòng (tránh deadlock).
        await repo.findRequest(target.request_id, { forUpdate: true });
        const payment = await repo.findPaymentById(paymentId, { forUpdate: true });
        // Kiểm tra trùng SAU khi giữ khóa: SePay gửi lại song song thì lượt sau chờ khóa và thấy dòng lượt trước đã commit.
        if (await repo.findPaymentByReference(reference)) return { result: 'DUPLICATE' };
        const received = Number(tx.transferAmount);
        if (!(received > 0)) return { result: 'IGNORED_ZERO_AMOUNT', payment_id: paymentId };
        const vnd = (n) => Math.round(n).toLocaleString('vi-VN') + 'đ';
        const sepayNote = (extra) => ['SePay #' + tx.id, tx.referenceCode, tx.gateway, extra].filter(Boolean).join(' · ');

        // Mã đã trả xong / mã cũ đã bị thay (FAILED): tiền vẫn về tài khoản -> GHI VÀO ĐƠN thành tiền dư để văn phòng hoàn,
        // không bỏ qua (trước đây trả ALREADY_PAID / PAYMENT_NOT_PENDING và tiền thật không có trong sổ).
        if (payment.payment_status !== 'PENDING') {
          const extra = await repo.insertPayment({
            request_id: payment.request_id, amount: received, payment_method: 'BANK_TRANSFER', payment_channel: 'ONLINE',
            payment_status: 'CONFIRMED', paid_at: now(), transaction_reference: reference,
            notes: sepayNote(`chuyển vào mã ${PAYMENT_CODE_PREFIX}${paymentId} ${payment.payment_status === 'CONFIRMED' ? 'đã thanh toán' : 'đã huỷ'} - kiểm tra / hoàn tiền`),
          });
          log.warn('SePay transfer to a closed payment code; credited to the request', { paymentId, serviceRequestId: Number(payment.request_id) });
          await notifier(client).requestCustomer(payment.request_id, {
            type: 'PAYMENT_RECEIVED', icon: '💰', title: 'HRMSS đã nhận thêm tiền chuyển khoản',
            body: `HRMSS đã nhận ${vnd(received)}. Nếu bạn chuyển dư, văn phòng sẽ liên hệ hoàn lại.`,
          });
          await createBillingOps(repo, { formulas, inspectionFee }).settleAfterWork(payment.request_id, null);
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
            notes: sepayNote(`chuyển thiếu ${vnd(requested - received)} so với mã ${PAYMENT_CODE_PREFIX}${paymentId}`),
          });
          await repo.updatePayment(payment.payment_id, { amount: requested - received });
          const txn = await repo.findOnlineTxnByPayment(payment.payment_id);
          if (txn) await repo.updateOnlineTxn(txn.online_transaction_id, { requested_amount: requested - received });
          log.warn('SePay transfer below the requested amount', { paymentId, serviceRequestId: Number(payment.request_id) });
          await notifier(client).requestCustomer(payment.request_id, {
            type: 'PAYMENT_RECEIVED', icon: '💰', title: 'HRMSS đã nhận một phần tiền chuyển khoản',
            body: `HRMSS đã nhận ${vnd(received)}, còn thiếu ${vnd(requested - received)}. Mở đơn để quét mã thanh toán phần còn lại.`,
          });
          await createBillingOps(repo, { formulas, inspectionFee }).settleAfterWork(payment.request_id, null);
          return { result: 'PARTIAL', payment_id: paymentId, received_amount: received, requested_amount: requested };
        }

        let outcome = 'CONFIRMED';
        let customerBody = 'HRMSS đã nhận được tiền chuyển khoản của bạn. Cảm ơn bạn!';
        if (received > requested) {
          outcome = 'OVERPAID';
          customerBody = `HRMSS đã nhận ${vnd(received)}, dư ${vnd(received - requested)} so với số cần trả. Văn phòng sẽ liên hệ hoàn lại phần dư.`;
          log.warn('SePay transfer above the requested amount', { paymentId, serviceRequestId: Number(payment.request_id) });
        }
        const note = sepayNote(outcome === 'OVERPAID' ? 'chuyển dư ' + vnd(received - requested) + ' - cần hoàn' : null);
        await confirmTransfer(repo, client, payment, { reference, by: null, note, amount: received, customerBody });
        return { result: outcome, payment_id: paymentId, received_amount: received, requested_amount: requested };
      });
      log.operation('UPDATE', 'payment', { action: 'sepay_' + result.result.toLowerCase(), paymentId: result.payment_id });
      return result;
    },

    // POST /office/requests/:id/payments/confirm — văn phòng đối soát tay (webhook lỗi, khách ghi sai nội dung, nộp tiền mặt).
    async officeConfirmPayment(staffId, rawId, input) {
      const data = parse(officeConfirmSchema, input, 'Invalid payment confirmation.');
      const { id } = parse(idSchema, { id: rawId }, 'Invalid request ID.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const ops = createBillingOps(repo, { formulas, inspectionFee });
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
    await createBillingOps(repo, { formulas, inspectionFee }).settleAfterWork(payment.request_id, by);
  }

  // Báo thợ (đang làm hoặc vừa nộp biên bản) là khách đã thanh toán, để màn chờ thanh toán của thợ tự cập nhật.
  async function notifyTechniciansPaid(client, request) {
    await notifier(client).requestPaymentTechnicians(request.request_id, {
      type: 'PAYMENT_RECEIVED', icon: '💰', title: ('Khách đã thanh toán đơn ' + (request.request_code ?? '')).trim(),
      body: 'HRMSS đã xác nhận khoản thanh toán của khách cho đơn này.',
    });
  }

  // Tóm tắt thanh toán đọc lại sau khi ghi (trạng thái đơn có thể vừa đổi).
  async function freshSummary(repo, ops, requestId) {
    const request = await repo.findRequest(requestId);
    return summary(request, await ops.bill(request), await ops.paymentState(requestId));
  }
}
