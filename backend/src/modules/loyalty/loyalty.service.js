// zod: thư viện kiểm tra dữ liệu đầu vào (query, body) theo khuôn mẫu khai báo sẵn.
import { z } from 'zod';
// Sinh mã voucher riêng cho ví (tiền tố + 6 ký tự ngẫu nhiên, không trùng).
import { generateWalletCode } from '../../shared/utils/voucher-code.js';
// Logger chung của backend để ghi nhật ký thao tác.
import { logger } from '../../shared/utils/logger.js';
// AppError: lỗi có mã HTTP + mã lỗi rõ ràng để error-handler trả về cho app.
import { AppError } from '../../shared/utils/app-error.js';
// withTransaction: mở giao dịch DB, thành công thì COMMIT, lỗi thì ROLLBACK toàn bộ.
import { withTransaction } from '../../db/transaction.js';
// Bảng hạng thành viên cố định: tính hạng hiện tại và hạng kế tiếp theo điểm trọn đời.
import { tierForPoints, nextTierForPoints } from '../../shared/constants/loyalty.js';
// Tầng truy vấn DB của phân hệ điểm/voucher.
import { createLoyaltyRepository } from './loyalty.repository.js';
// Bộ gửi thông báo trong app (ghi bảng notification + đẩy realtime); đặt tên defaultNotifier để test thay được.
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
// Hàm parse dùng chung: sai khuôn thì ném lỗi 400 VALIDATION_ERROR kèm danh sách trường lỗi.
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

// Logger con có nhãn 'Loyalty' để dễ lọc log của phân hệ này.
const log = logger.child('Loyalty');

// Khuôn query của GET /customer/loyalty: trang (mặc định 1) và số dòng mỗi trang (1–50, mặc định 20).
// .strict(): gửi thêm tham số lạ thì báo lỗi, không lặng lẽ bỏ qua.
const historyQuerySchema = z.object({
  // page: số nguyên >= 1; z.coerce đổi chữ "2" trên URL thành số 2.
  page: z.coerce.number().int().min(1).default(1),
  // limit: tối đa 50 để một lần gọi không kéo quá nhiều dữ liệu.
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
// Khuôn query của GET /customer/vouchers: lọc ví theo trạng thái, mặc định chỉ mã còn dùng được.
const walletQuerySchema = z.object({
  // status: một trong 4 giá trị; ALL = lấy tất cả.
  status: z.enum(['AVAILABLE', 'USED', 'EXPIRED', 'ALL']).default('AVAILABLE'),
}).strict();
// Khuôn body của POST /customer/vouchers/redeem: chỉ nhận đúng một trường voucher_id.
const redeemSchema = z.object({
  // voucher_id: chuỗi số dương (tối đa 19 chữ số, không bắt đầu bằng 0) hoặc số nguyên dương.
  // .transform(String): đổi về chuỗi để giữ chính xác id lớn (bigint) khi truyền xuống DB.
  voucher_id: z.union([z.string().regex(/^[1-9]\d{0,18}$/), z.number().int().positive()], { message: 'Invalid voucher_id.' })
    .transform(String),
}).strict();

// Bọc hàm parse chung: input rỗng (undefined/null) coi như object rỗng; trường lỗi mặc định ghi là 'body'.
const parseOrThrow = (schema, input, message, field = 'body') => sharedParse(schema, input ?? {}, message, field);

// toNum: đổi id sang số nếu nằm trong giới hạn an toàn của JS, quá lớn thì giữ dạng chuỗi để không sai số.
const toNum = (v) => (v == null ? null : (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)));
// money: định dạng tiền thành chuỗi 2 số lẻ (vd. "50000.00"); null giữ null.
const money = (v) => (v == null ? null : Number(v).toFixed(2));
// iso: đổi ngày giờ sang chuỗi chuẩn ISO để app đọc thống nhất; không có thì null.
const iso = (d) => (d ? new Date(d).toISOString() : null);

// Thông tin mẫu voucher cho app hiển thị. Không tính số tiền giảm ở đây (công thức tiền: AIAS Mức 1).
// Đổi tên cột DB sang tên trường gọn cho app (vd. voucher_source -> source).
const toVoucherDto = (v) => ({
  // Mã mẫu voucher (app gửi lại khi đổi điểm).
  voucher_id: toNum(v.voucher_id),
  // Nguồn: PUBLIC (mã công khai) hoặc REDEEM (đổi bằng điểm)...
  source: v.voucher_source,
  // Mã công khai để khách nhập tay; mẫu đổi điểm không có thì null.
  code: v.voucher_code ?? null,
  // Tên hiển thị của voucher.
  label: v.label,
  // Số tiền giảm cố định (nếu là voucher giảm tiền).
  discount_amount: money(v.discount_amount),
  // Phần trăm giảm (nếu là voucher giảm theo %).
  discount_percent: v.discount_percent == null ? null : Number(v.discount_percent),
  // Mức giảm tối đa khi giảm theo %.
  max_discount_amount: money(v.max_discount_amount),
  // Giá trị đơn tối thiểu để được dùng voucher.
  min_order_amount: money(v.min_order_amount),
  // Số điểm cần để đổi (chỉ có ở mẫu REDEEM).
  point_cost: v.point_cost == null ? null : Number(v.point_cost),
  // Số ngày mã còn dùng được kể từ lúc đổi.
  valid_days: v.valid_days == null ? null : Number(v.valid_days),
  // Ngày mẫu voucher hết hiệu lực.
  valid_to: iso(v.valid_to),
});

// Đổi một mã trong ví sang dạng app hiển thị; now dùng để tính mã đã hết hạn hay chưa.
const toWalletDto = (w, now) => {
  // Hết hạn khi DB đã ghi EXPIRED, hoặc mã còn AVAILABLE nhưng ngày hết hạn đã qua (DB chưa kịp đổi trạng thái).
  const expired = w.voucher_status === 'EXPIRED' || (w.voucher_status === 'AVAILABLE' && w.expires_at && new Date(w.expires_at) <= now);
  // Trả object gửi cho app.
  return {
    // Mã dòng trong ví.
    customer_voucher_id: toNum(w.customer_voucher_id),
    // Mã voucher riêng của khách (nhập ở bước thanh toán).
    code: w.voucher_code,
    // Trạng thái thực tế tại lúc xem (đã tính hết hạn ở trên).
    status: expired ? 'EXPIRED' : w.voucher_status,
    // Ngày phát mã.
    issued_at: iso(w.issued_at),
    // Ngày hết hạn của mã.
    expires_at: iso(w.expires_at),
    // Ngày đã dùng mã (nếu đã dùng).
    used_at: iso(w.used_at),
    // Đơn đã sinh ra mã này (nếu mã được tặng từ một đơn).
    source_request_id: toNum(w.source_request_id),
    // Đơn đã dùng mã này.
    used_request_id: toNum(w.used_request_id),
    // Thông tin mẫu voucher đi kèm (tên, mức giảm...).
    voucher: toVoucherDto(w.voucher),
  };
};

// Đổi thông tin một hạng thành viên sang dạng app hiển thị; không có hạng thì trả null.
const toTierDto = (t) => (t ? {
  // Mã hạng, tên hạng, số điểm trọn đời tối thiểu để đạt hạng.
  tier_code: t.tier_code, tier_name: t.tier_name, min_lifetime_points: t.min_lifetime_points,
  // Quyền lợi của hạng: số ngày bảo hành và phần trăm giảm giá vật tư.
  warranty_days: t.warranty_days, part_discount_percent: t.part_discount_percent,
} : null);


// Điểm, hạng thành viên, ví voucher và đổi điểm của Khách (app: màn "Điểm thưởng", "Ví voucher").
// Các tham số đều có mặc định; test có thể truyền bản giả để chạy không cần DB thật.
export function createLoyaltyService({
  // Hàm mở transaction DB.
  transaction = withTransaction,
  // Hàm tạo repository (truy vấn DB).
  repository = createLoyaltyRepository,
  // Bộ gửi thông báo trong app.
  notifier = defaultNotifier,
  // Hàm lấy thời điểm hiện tại (test có thể cố định giờ).
  now = () => new Date(),
} = {}) {
  // Trả về các hàm nghiệp vụ để routes gọi.
  return {
    // Số dư điểm, hạng hiện tại / kế tiếp và sổ điểm (phân trang).
    async getSummary(userId, query) {
      // f: query đã kiểm tra (page, limit); sai khuôn -> 400.
      const f = parseOrThrow(historyQuerySchema, query, 'Invalid parameters.', 'query');
      // repo: repository đọc thường (không cần transaction).
      const repo = repository();
      // customer: hồ sơ khách của tài khoản đang đăng nhập (có thể null nếu chưa có hồ sơ).
      const customer = await repo.findCustomerByUserId(userId);
      // points: số điểm còn dùng được để đổi; chưa có hồ sơ thì 0.
      const points = Number(customer?.points ?? 0);
      // lifetime: tổng điểm tích lũy trọn đời (không giảm khi đổi), dùng để xếp hạng.
      const lifetime = Number(customer?.lifetime_points ?? 0);
      // next: hạng kế tiếp; null nếu đã ở hạng cao nhất.
      const next = nextTierForPoints(lifetime);
      // history: sổ điểm của trang yêu cầu; chưa có hồ sơ khách thì trả rỗng.
      const history = customer ? await repo.listPointHistory(customer.customer_id, f) : { rows: [], count: 0 };
      // total: tổng số dòng sổ điểm (để app biết có bao nhiêu trang).
      const total = Number(history.count);
      // Trả dữ liệu cho màn "Điểm thưởng".
      return {
        // Số dư điểm hiện tại.
        points,
        // Điểm trọn đời.
        lifetime_points: lifetime,
        // Hạng hiện tại tính theo điểm trọn đời.
        tier: toTierDto(tierForPoints(lifetime)),
        // Hạng kế tiếp kèm số điểm còn thiếu (points_needed) để app vẽ thanh tiến độ.
        next_tier: next ? { ...toTierDto(next), points_needed: next.min_lifetime_points - lifetime } : null,
        // Lịch sử điểm: đổi từng dòng DB sang dạng app hiển thị.
        history: history.rows.map((h) => ({
          // Mã giao dịch điểm.
          point_transaction_id: toNum(h.point_transaction_id),
          // Lý do cộng/trừ (vd. REDEEM = đổi voucher).
          reason_type: h.reason_type,
          // Số điểm thay đổi: dương là cộng, âm là trừ.
          points_delta: Number(h.points_delta),
          // Tiêu đề hiển thị.
          title: h.title,
          // Đơn liên quan (nếu có).
          request_id: toNum(h.request_id),
          // Mã ví liên quan (nếu là lần đổi voucher).
          customer_voucher_id: toNum(h.customer_voucher_id),
          // Thời điểm ghi.
          created_at: iso(h.created_at),
        })),
        // Thông tin phân trang; totalPages tối thiểu là 1 kể cả khi chưa có dòng nào.
        pagination: { page: f.page, limit: f.limit, total, totalPages: Math.ceil(total / f.limit) || 1 },
      };
    },

    // Mã công khai (nhập tay ở bước đặt lịch) và các mẫu đổi điểm đang mở.
    async listCatalog() {
      // rows: mọi mẫu PUBLIC và REDEEM còn hiệu lực ở thời điểm hiện tại.
      const rows = await repository().listActiveVouchers(['PUBLIC', 'REDEEM'], now());
      // Tách thành 2 nhóm để app hiển thị 2 khu riêng.
      return {
        // Nhóm mã công khai.
        public_vouchers: rows.filter((v) => v.voucher_source === 'PUBLIC').map(toVoucherDto),
        // Nhóm ưu đãi đổi điểm.
        redeem_options: rows.filter((v) => v.voucher_source === 'REDEEM').map(toVoucherDto),
      };
    },

    // Ví voucher của khách, lọc theo trạng thái (mặc định AVAILABLE).
    async listWallet(userId, query) {
      // f: query đã kiểm tra (status).
      const f = parseOrThrow(walletQuerySchema, query, 'Invalid parameters.', 'query');
      // repo: repository đọc thường.
      const repo = repository();
      // customer: hồ sơ khách của tài khoản đang đăng nhập.
      const customer = await repo.findCustomerByUserId(userId);
      // Chưa có hồ sơ khách thì ví rỗng.
      if (!customer) return { items: [] };
      // at: thời điểm xem ví, dùng chung để tính hết hạn cho mọi mã.
      const at = now();
      // AVAILABLE/EXPIRED tính theo expires_at tại thời điểm xem (DB chưa có job chuyển trạng thái hết hạn).
      // Nên AVAILABLE/EXPIRED phải lấy cả hai rồi lọc sau; USED lọc thẳng ở DB.
      const rows = await repo.listWallet(customer.customer_id, f.status === 'USED' ? 'USED' : null);
      // items: đổi sang dạng app rồi giữ lại mã đúng trạng thái yêu cầu (ALL thì giữ hết).
      const items = rows.map((w) => toWalletDto(w, at)).filter((w) => f.status === 'ALL' || w.status === f.status);
      // Trả danh sách mã trong ví.
      return { items };
    },

    // Đổi điểm lấy voucher: trừ point_cost của mẫu REDEEM, phát mã riêng vào ví. Một transaction, khóa dòng khách.
    async redeem(userId, input) {
      // voucherId: mã mẫu đổi điểm khách chọn (đã kiểm tra khuôn và đổi về chuỗi).
      const { voucher_id: voucherId } = parseOrThrow(redeemSchema, input, 'Invalid redemption data.');
      // Chạy cả quá trình trong một transaction: lỗi ở bất kỳ bước nào thì không trừ điểm, không phát mã.
      const result = await transaction(async (client) => {
        // repo: repository chạy trong transaction này (client).
        const repo = repository(client);
        // at: thời điểm đổi, dùng chung cho kiểm tra hiệu lực và tính ngày hết hạn.
        const at = now();
        // template: mẫu đổi điểm còn hiệu lực.
        const template = await repo.findActiveRedeemTemplate(voucherId, at);
        // Không có mẫu hoặc đã hết hạn -> 404.
        if (!template) throw new AppError(404, 'VOUCHER_NOT_FOUND', 'Redemption offer not found or expired.');
        // customer: hồ sơ khách, khóa dòng (FOR UPDATE) để hai lần đổi cùng lúc không cùng dùng một số dư.
        const customer = await repo.findCustomerByUserId(userId, { forUpdate: true });
        // cost: số điểm mẫu yêu cầu.
        const cost = Number(template.point_cost);
        // balance: số điểm khách đang có.
        const balance = Number(customer?.points ?? 0);
        // Không có hồ sơ khách hoặc không đủ điểm -> 409.
        if (!customer || balance < cost) {
          // Báo rõ số điểm cần và số điểm đang có.
          throw new AppError(409, 'INSUFFICIENT_POINTS', `You need ${cost} points; you have ${balance}.`);
        }

        // code: mã ví mới = tiền tố của mẫu + ký tự ngẫu nhiên; kiểm tra trong DB để không trùng.
        const code = await generateWalletCode(template.code_prefix, (c) => repo.walletCodeExists(c));
        // Thử nhiều lần vẫn trùng (hiếm) -> 503, báo khách thử lại.
        if (!code) throw new AppError(503, 'VOUCHER_CODE_UNAVAILABLE', 'Could not generate a voucher code. Please try again.');

        // wallet: dòng mới trong ví voucher của khách.
        const wallet = await repo.insertWalletVoucher({
          // Ví của khách nào.
          customer_id: customer.customer_id,
          // Phát từ mẫu nào.
          voucher_id: template.voucher_id,
          // Mã riêng vừa sinh.
          voucher_code: code,
          // Mã mới thì dùng được ngay.
          voucher_status: 'AVAILABLE',
          // Hạn dùng = lúc đổi + valid_days ngày (86400000 ms = 1 ngày); mẫu không đặt số ngày thì không hết hạn.
          expires_at: template.valid_days ? new Date(at.getTime() + Number(template.valid_days) * 86400000) : null,
        });
        // Ghi sổ điểm: trừ điểm; trigger DB tự cập nhật customer.points.
        await repo.insertPointTransaction({
          // Khách bị trừ điểm.
          customer_id: customer.customer_id,
          // Lý do: đổi điểm.
          reason_type: 'REDEEM',
          // Số âm = trừ điểm.
          points_delta: -cost,
          // Tiêu đề hiển thị trong lịch sử, cắt tối đa 255 ký tự cho vừa cột DB.
          title: `Đổi ${template.label} (${code})`.slice(0, 255),
          // Liên kết với mã ví vừa phát.
          customer_voucher_id: wallet.customer_voucher_id,
          // Người thực hiện: chính khách.
          created_by: userId,
        });
        // Gửi thông báo trong app cho khách (cùng transaction: lỗi thì thông báo cũng không còn).
        await notifier(client).users([userId], {
          // Loại thông báo, biểu tượng, tiêu đề.
          type: 'POINTS_REDEEMED', icon: '🎁', title: 'Đổi điểm thành công',
          // Nội dung báo mã đã vào ví.
          body: `Mã ${code} đã vào ví voucher, dùng ở bước thanh toán.`,
        });
        // Kết quả trả về app.
        return {
          // Số điểm còn lại sau khi trừ.
          points: balance - cost,
          // Mã vừa đổi (gắn thông tin mẫu để app hiển thị ngay).
          voucher: toWalletDto({ ...wallet, voucher: template }, at),
        };
      });
      // Ghi nhật ký thao tác sau khi transaction đã thành công.
      log.operation('CREATE', 'customer_voucher', { action: 'redeem', voucherId, customerVoucherId: result.voucher.customer_voucher_id });
      // Trả kết quả cho routes.
      return result;
    },
  };
}
