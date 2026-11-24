import { z } from 'zod';
import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { createNotificationsRepository } from './notifications.repository.js';
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

// Logger con có nhãn 'Notifications' để dễ lọc log.
const log = logger.child('Notifications');

// Khuôn query của GET /notifications; .strict() = gửi tham số lạ thì báo lỗi.
const listSchema = z.object({
  unread_only: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
// Khuôn mã thông báo trên URL: chuỗi số dương (tối đa 19 chữ số, không bắt đầu bằng 0).
const idSchema = z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/, 'Invalid ID.') });

// Parse Zod (input thiếu thì coi là {}); lỗi trả 400 với vị trí 'query'.
const parseOrThrow = (schema, input, message) => sharedParse(schema, input ?? {}, message, 'query');

// ID dạng số nếu nằm trong safe integer, ngược lại giữ chuỗi.
const toNum = (v) => (v == null ? null : (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)));
// iso: đổi ngày giờ sang chuỗi chuẩn ISO; không có thì null.
const iso = (d) => (d ? new Date(d).toISOString() : null);
// Dòng notification -> object trả về app (notification_type đổi tên thành type).
const toDto = (r) => ({
  notification_id: toNum(r.notification_id),
  type: r.notification_type,
  title: r.title,
  body: r.body ?? null,
  icon: r.icon ?? null,
  request_id: toNum(r.request_id),
  is_read: Boolean(r.is_read),
  created_at: iso(r.created_at),
  read_at: iso(r.read_at),
});

// Hộp thông báo của chính người dùng đang đăng nhập (mọi vai trò: khách, thợ, nhân viên...).
export function createNotificationsService({ repository = createNotificationsRepository } = {}) {
  return {
    // Danh sách thông báo có phân trang + tổng số chưa đọc (không phụ thuộc bộ lọc unread_only).
    async list(userId, query) {
      const f = parseOrThrow(listSchema, query, 'Invalid parameters.');
      const repo = repository();
      const [{ rows, count }, unread] = await Promise.all([
        repo.list({ recipientId: userId, unreadOnly: f.unread_only, page: f.page, limit: f.limit }),
        repo.countUnread(userId),
      ]);
      return {
        items: rows.map(toDto),
        unread_count: Number(unread),
        pagination: { page: f.page, limit: f.limit, total: Number(count), totalPages: Math.ceil(Number(count) / f.limit) || 1 },
      };
    },

    // Đánh dấu 1 thông báo đã đọc; 404 nếu không phải thông báo của người này. Trả lại số chưa đọc mới.
    async markRead(userId, rawId) {
      const { id } = parseOrThrow(idSchema, { id: String(rawId ?? '') }, 'Invalid notification ID.');
      const repo = repository();
      if (!await repo.markRead(id, userId)) throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found.');
      return { notification_id: toNum(id), is_read: true, unread_count: Number(await repo.countUnread(userId)) };
    },

    // Đánh dấu đã đọc tất cả; trả số dòng đã đổi.
    async markAllRead(userId) {
      const repo = repository();
      const updated = await repo.markAllRead(userId);
      log.operation('UPDATE', 'notification', { action: 'read_all', updated: Number(updated) });
      return { updated: Number(updated), unread_count: 0 };
    },

    // Xóa một thông báo của người nhận; 404 nếu ID sai hoặc không thuộc người này.
    async deleteOne(userId, rawId) {
      const { id } = parseOrThrow(idSchema, { id: String(rawId ?? '') }, 'Invalid notification ID.');
      const repo = repository();
      const deleted = await repo.deleteOne(id, userId);
      if (!deleted) throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found.');
      const unreadCount = Number(await repo.countUnread(userId));
      log.operation('DELETE', 'notification', { notificationId: id });
      return { notification_id: toNum(id), deleted: true, unread_count: unreadCount };
    },

    // Xóa đã đọc cho nút dọn thông báo đã xử lý trên web.
    async deleteRead(userId) {
      const repo = repository();
      const deleted = await repo.deleteMany(userId, { readOnly: true });
      const unreadCount = Number(await repo.countUnread(userId));
      log.operation('DELETE', 'notification', { action: 'delete_read', deleted: Number(deleted) });
      return { deleted: Number(deleted), unread_count: unreadCount };
    },

    // Xóa toàn bộ thông báo của người nhận (dùng cho thao tác dọn sạch trong app).
    async deleteAll(userId) {
      const repo = repository();
      const deleted = await repo.deleteMany(userId);
      log.operation('DELETE', 'notification', { action: 'delete_all', deleted: Number(deleted) });
      return { deleted: Number(deleted), unread_count: 0 };
    },
  };
}
