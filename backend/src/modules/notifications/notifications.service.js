// zod: thư viện kiểm tra dữ liệu đầu vào (query, id) theo khuôn mẫu khai báo sẵn.
import { z } from 'zod';
// Logger chung của backend để ghi nhật ký thao tác.
import { logger } from '../../shared/utils/logger.js';
// AppError: lỗi có mã HTTP + mã lỗi rõ ràng để error-handler trả về cho app.
import { AppError } from '../../shared/utils/app-error.js';
// Tầng truy vấn bảng notification.
import { createNotificationsRepository } from './notifications.repository.js';
// Hàm parse dùng chung: sai khuôn thì ném lỗi 400 VALIDATION_ERROR kèm danh sách trường lỗi.
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

// Logger con có nhãn 'Notifications' để dễ lọc log.
const log = logger.child('Notifications');

// Khuôn query của GET /notifications; .strict() = gửi tham số lạ thì báo lỗi.
const listSchema = z.object({
  // unread_only: chỉ nhận chữ "true"/"false" trên URL, mặc định "false", rồi đổi thành true/false thật.
  unread_only: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // page: trang thứ mấy, số nguyên >= 1, mặc định 1.
  page: z.coerce.number().int().min(1).default(1),
  // limit: số dòng mỗi trang, 1–50, mặc định 20.
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
// Khuôn mã thông báo trên URL: chuỗi số dương (tối đa 19 chữ số, không bắt đầu bằng 0).
const idSchema = z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/, 'Invalid ID.') });

// Bọc hàm parse chung: input rỗng coi như object rỗng; trường lỗi mặc định ghi là 'query'.
const parseOrThrow = (schema, input, message) => sharedParse(schema, input ?? {}, message, 'query');

// toNum: đổi id sang số nếu an toàn trong JS, quá lớn thì giữ chuỗi để không sai số.
const toNum = (v) => (v == null ? null : (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)));
// iso: đổi ngày giờ sang chuỗi chuẩn ISO; không có thì null.
const iso = (d) => (d ? new Date(d).toISOString() : null);
// toDto: đổi một dòng DB sang dạng app hiển thị (đổi tên notification_type -> type).
const toDto = (r) => ({
  // Mã thông báo (app gửi lại khi đánh dấu đã đọc).
  notification_id: toNum(r.notification_id),
  // Loại thông báo để app chọn cách hiển thị / màn cần mở.
  type: r.notification_type,
  // Tiêu đề.
  title: r.title,
  // Nội dung; không có thì null.
  body: r.body ?? null,
  // Biểu tượng (emoji); không có thì null.
  icon: r.icon ?? null,
  // Đơn liên quan để bấm vào mở đơn.
  request_id: toNum(r.request_id),
  // Đã đọc hay chưa (ép về true/false).
  is_read: Boolean(r.is_read),
  // Thời điểm tạo.
  created_at: iso(r.created_at),
  // Thời điểm đọc.
  read_at: iso(r.read_at),
});

// Hộp thông báo của chính người dùng đang đăng nhập (khách hoặc thợ).
// repository truyền vào được để test thay bằng bản giả.
export function createNotificationsService({ repository = createNotificationsRepository } = {}) {
  // Trả về các hàm nghiệp vụ để routes gọi.
  return {
    // Danh sách thông báo của userId theo bộ lọc trong query.
    async list(userId, query) {
      // f: query đã kiểm tra (unread_only, page, limit).
      const f = parseOrThrow(listSchema, query, 'Invalid parameters.');
      // repo: repository đọc thường (không cần transaction).
      const repo = repository();
      // Chạy song song 2 truy vấn cho nhanh: lấy trang thông báo và đếm số chưa đọc.
      const [{ rows, count }, unread] = await Promise.all([
        // Trang thông báo của chính người dùng.
        repo.list({ recipientId: userId, unreadOnly: f.unread_only, page: f.page, limit: f.limit }),
        // Tổng số chưa đọc (cho chấm đỏ trên chuông).
        repo.countUnread(userId),
      ]);
      // Trả dữ liệu cho app.
      return {
        // Danh sách thông báo đã đổi sang dạng app.
        items: rows.map(toDto),
        // Số thông báo chưa đọc.
        unread_count: Number(unread),
        // Phân trang; totalPages tối thiểu là 1.
        pagination: { page: f.page, limit: f.limit, total: Number(count), totalPages: Math.ceil(Number(count) / f.limit) || 1 },
      };
    },

    // Đánh dấu một thông báo đã đọc.
    async markRead(userId, rawId) {
      // id: mã thông báo trên URL đã kiểm tra là số hợp lệ (sai -> 400).
      const { id } = parseOrThrow(idSchema, { id: String(rawId ?? '') }, 'Invalid notification ID.');
      // repo: repository đọc/ghi thường.
      const repo = repository();
      // Không tìm thấy hoặc thông báo của người khác -> 404 (không tiết lộ là có tồn tại).
      if (!await repo.markRead(id, userId)) throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found.');
      // Trả mã thông báo, trạng thái đã đọc và số chưa đọc mới để app cập nhật chuông.
      return { notification_id: toNum(id), is_read: true, unread_count: Number(await repo.countUnread(userId)) };
    },

    // Đánh dấu mọi thông báo của userId là đã đọc.
    async markAllRead(userId) {
      // repo: repository đọc/ghi thường.
      const repo = repository();
      // updated: số thông báo vừa được đánh dấu.
      const updated = await repo.markAllRead(userId);
      // Ghi nhật ký thao tác cập nhật.
      log.operation('UPDATE', 'notification', { action: 'read_all', updated: Number(updated) });
      // Sau khi đọc hết thì số chưa đọc chắc chắn là 0.
      return { updated: Number(updated), unread_count: 0 };
    },
  };
}
