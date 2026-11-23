import { z } from 'zod';
import { generateWalletCode } from '../../shared/utils/voucher-code.js';
import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { tierForPoints, nextTierForPoints } from '../../shared/constants/loyalty.js';
import { createLoyaltyRepository } from './loyalty.repository.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

// Logger con có nhãn 'Loyalty' để dễ lọc log của phân hệ này.
const log = logger.child('Loyalty');

// Khuôn query của GET /customer/loyalty: trang (mặc định 1) và số dòng mỗi trang (1–50, mặc định 20).
// .strict(): gửi thêm tham số lạ thì báo lỗi, không lặng lẽ bỏ qua.
const historyQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
// Khuôn query của GET /customer/vouchers: lọc ví theo trạng thái, mặc định chỉ mã còn dùng được.
const walletQuerySchema = z.object({
  status: z.enum(['AVAILABLE', 'USED', 'EXPIRED', 'ALL']).default('AVAILABLE'),
}).strict();
// Khuôn body của POST /customer/vouchers/redeem: chỉ nhận đúng một trường voucher_id.
const redeemSchema = z.object({
  voucher_id: z.union([z.string().regex(/^[1-9]\d{0,18}$/), z.number().int().positive()], { message: 'Invalid voucher_id.' })
    .transform(String),
}).strict();

// Parse Zod (input thiếu thì coi là {}); lỗi trả 400 kèm vị trí field (mặc định 'body').
const parseOrThrow = (schema, input, message, field = 'body') => sharedParse(schema, input ?? {}, message, field);

// ID dạng số nếu nằm trong safe integer, ngược lại giữ chuỗi.
const toNum = (v) => (v == null ? null : (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)));
// Số tiền trả dạng chuỗi 2 chữ số thập phân (vd "50000.00"); null giữ null.
const money = (v) => (v == null ? null : Number(v).toFixed(2));
// iso: đổi ngày giờ sang chuỗi chuẩn ISO để app đọc thống nhất; không có thì null.
const iso = (d) => (d ? new Date(d).toISOString() : null);

// Thông tin mẫu voucher cho app hiển thị. Không tính số tiền giảm ở đây (công thức tiền: AIAS Mức 1).
// Đổi tên cột DB sang tên trường gọn cho app (vd. voucher_source -> source).
const toVoucherDto = (v) => ({
  voucher_id: toNum(v.voucher_id),
  source: v.voucher_source,
  code: v.voucher_code ?? null,
  label: v.label,
  discount_amount: money(v.discount_amount),
  discount_percent: v.discount_percent == null ? null : Number(v.discount_percent),
  max_discount_amount: money(v.max_discount_amount),
  min_order_amount: money(v.min_order_amount),
  point_cost: v.point_cost == null ? null : Number(v.point_cost),
  valid_days: v.valid_days == null ? null : Number(v.valid_days),
  valid_to: iso(v.valid_to),
});

// Một voucher trong ví. Lưu ý: AVAILABLE nhưng expires_at đã qua thì trả EXPIRED (DB không tự đổi trạng thái).
const toWalletDto = (w, now) => {
  const expired = w.voucher_status === 'EXPIRED' || (w.voucher_status === 'AVAILABLE' && w.expires_at && new Date(w.expires_at) <= now);
  return {
    customer_voucher_id: toNum(w.customer_voucher_id),
    code: w.voucher_code,
    status: expired ? 'EXPIRED' : w.voucher_status,
    issued_at: iso(w.issued_at),
    expires_at: iso(w.expires_at),
    used_at: iso(w.used_at),
    source_request_id: toNum(w.source_request_id),
    used_request_id: toNum(w.used_request_id),
    voucher: toVoucherDto(w.voucher),
  };
};

// Thông tin hạng thành viên (warranty_days của hạng chỉ còn để hiển thị, BH thực tế theo dịch vụ).
const toTierDto = (t) => (t ? {
  tier_code: t.tier_code, tier_name: t.tier_name, min_lifetime_points: t.min_lifetime_points,
  warranty_days: t.warranty_days, part_discount_percent: t.part_discount_percent,
} : null);


// Điểm, hạng thành viên, ví voucher và đổi điểm của Khách (app: màn "Điểm thưởng", "Ví voucher").
// Các tham số đều có mặc định; test có thể truyền bản giả để chạy không cần DB thật.
export function createLoyaltyService({
  transaction = withTransaction,
  repository = createLoyaltyRepository,
  notifier = defaultNotifier,
  now = () => new Date(),
} = {}) {
  return {
    // Số dư điểm, hạng hiện tại / kế tiếp và sổ điểm (phân trang).
    async getSummary(userId, query) {
      const f = parseOrThrow(historyQuerySchema, query, 'Invalid parameters.', 'query');
      const repo = repository();
      const customer = await repo.findCustomerByUserId(userId);
      const points = Number(customer?.points ?? 0);
      const lifetime = Number(customer?.lifetime_points ?? 0);
      const next = nextTierForPoints(lifetime);
      const history = customer ? await repo.listPointHistory(customer.customer_id, f) : { rows: [], count: 0 };
      const total = Number(history.count);
      return {
        points,
        lifetime_points: lifetime,
        tier: toTierDto(tierForPoints(lifetime)),
        next_tier: next ? { ...toTierDto(next), points_needed: next.min_lifetime_points - lifetime } : null,
        history: history.rows.map((h) => ({
          point_transaction_id: toNum(h.point_transaction_id),
          reason_type: h.reason_type,
          points_delta: Number(h.points_delta),
          title: h.title,
          request_id: toNum(h.request_id),
          customer_voucher_id: toNum(h.customer_voucher_id),
          created_at: iso(h.created_at),
        })),
        pagination: { page: f.page, limit: f.limit, total, totalPages: Math.ceil(total / f.limit) || 1 },
      };
    },

    // Mã công khai (nhập tay ở bước đặt lịch) và các mẫu đổi điểm đang mở.
    async listCatalog() {
      const rows = await repository().listActiveVouchers(['PUBLIC', 'REDEEM'], now());
      return {
        public_vouchers: rows.filter((v) => v.voucher_source === 'PUBLIC').map(toVoucherDto),
        redeem_options: rows.filter((v) => v.voucher_source === 'REDEEM').map(toVoucherDto),
      };
    },

    // Ví voucher của khách theo status (mặc định AVAILABLE); chưa có hồ sơ khách thì trả rỗng.
    async listWallet(userId, query) {
      const f = parseOrThrow(walletQuerySchema, query, 'Invalid parameters.', 'query');
      const repo = repository();
      const customer = await repo.findCustomerByUserId(userId);
      if (!customer) return { items: [] };
      const at = now();
      // AVAILABLE/EXPIRED tính theo expires_at tại thời điểm xem (DB chưa có job chuyển trạng thái hết hạn).
      // Nên AVAILABLE/EXPIRED phải lấy cả hai rồi lọc sau; USED lọc thẳng ở DB.
      const rows = await repo.listWallet(customer.customer_id, f.status === 'USED' ? 'USED' : null);
      const items = rows.map((w) => toWalletDto(w, at)).filter((w) => f.status === 'ALL' || w.status === f.status);
      return { items };
    },

    // Đổi điểm lấy voucher: trừ point_cost của mẫu REDEEM, phát mã riêng vào ví. Một transaction, khóa dòng khách.
    // Hạn dùng = lúc đổi + valid_days ngày (không có valid_days thì không hết hạn). Điểm thực tế do trigger DB trừ.
    async redeem(userId, input) {
      const { voucher_id: voucherId } = parseOrThrow(redeemSchema, input, 'Invalid redemption data.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const at = now();
        const template = await repo.findActiveRedeemTemplate(voucherId, at);
        if (!template) throw new AppError(404, 'VOUCHER_NOT_FOUND', 'Redemption offer not found or expired.');
        const customer = await repo.findCustomerByUserId(userId, { forUpdate: true });
        const cost = Number(template.point_cost);
        const balance = Number(customer?.points ?? 0);
        if (!customer || balance < cost) {
          throw new AppError(409, 'INSUFFICIENT_POINTS', `You need ${cost} points; you have ${balance}.`);
        }

        const code = await generateWalletCode(template.code_prefix, (c) => repo.walletCodeExists(c));
        if (!code) throw new AppError(503, 'VOUCHER_CODE_UNAVAILABLE', 'Could not generate a voucher code. Please try again.');

        const wallet = await repo.insertWalletVoucher({
          customer_id: customer.customer_id,
          voucher_id: template.voucher_id,
          voucher_code: code,
          voucher_status: 'AVAILABLE',
          expires_at: template.valid_days ? new Date(at.getTime() + Number(template.valid_days) * 86400000) : null,
        });
        await repo.insertPointTransaction({
          customer_id: customer.customer_id,
          reason_type: 'REDEEM',
          points_delta: -cost,
          title: `Đổi ${template.label} (${code})`.slice(0, 255),
          customer_voucher_id: wallet.customer_voucher_id,
          created_by: userId,
        });
        await notifier(client).users([userId], {
          type: 'POINTS_REDEEMED', icon: '🎁', title: 'Đổi điểm thành công',
          body: `Mã ${code} đã vào ví voucher, dùng ở bước thanh toán.`,
        });
        return {
          points: balance - cost,
          voucher: toWalletDto({ ...wallet, voucher: template }, at),
        };
      });
      log.operation('CREATE', 'customer_voucher', { action: 'redeem', voucherId, customerVoucherId: result.voucher.customer_voucher_id });
      return result;
    },
  };
}
