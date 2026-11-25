import { z } from 'zod';
import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { createNotificationsRepository } from './notifications.repository.js';
import { parseOrThrow as sharedParse, pageFields, ID_PATTERN } from '../../shared/utils/validation.js';
import { isoOrNull, toId } from '../../shared/utils/format.js';

// Logger con có nhãn 'Notifications' để dễ lọc log.
const log = logger.child('Notifications');

// Khuôn query của GET /notifications; .strict() = gửi tham số lạ thì báo lỗi.
const listSchema = z.object({
  unread_only: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  ...pageFields({ maxLimit: 50 }),
}).strict();
// Khuôn mã thông báo trên URL: chuỗi số dương (tối đa 19 chữ số, không bắt đầu bằng 0).
const idSchema = z.object({ id: z.string().regex(ID_PATTERN, 'Invalid ID.') });

// Parse Zod (input thiếu thì coi là {}); lỗi trả 400 với vị trí 'query'.
const parseOrThrow = (schema, input, message) => sharedParse(schema, input ?? {}, message, 'query');

// Dòng notification -> object trả về app (notification_type đổi tên thành type).
const toDto = (r) => ({
  notification_id: toId(r.notification_id),
  type: r.notification_type,
  title: r.title,
  body: r.body ?? null,
  icon: r.icon ?? null,
  request_id: toId(r.request_id),
  is_read: Boolean(r.is_read),
  created_at: isoOrNull(r.created_at),
  read_at: isoOrNull(r.read_at),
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
      return { notification_id: toId(id), is_read: true, unread_count: Number(await repo.countUnread(userId)) };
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
      return { notification_id: toId(id), deleted: true, unread_count: unreadCount };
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
