import { z } from 'zod';
import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { createNotificationsRepository } from './notifications.repository.js';

const log = logger.child('Notifications');

const listSchema = z.object({
  unread_only: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
const idSchema = z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/, 'ID không hợp lệ.') });

function parseOrThrow(schema, input, message) {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', message,
      parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'query', message: i.message })));
  }
  return parsed.data;
}

const toNum = (v) => (v == null ? null : (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)));
const iso = (d) => (d ? new Date(d).toISOString() : null);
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

// Hộp thông báo của chính người dùng đang đăng nhập (khách hoặc thợ).
export function createNotificationsService({ repository = createNotificationsRepository } = {}) {
  return {
    async list(userId, query) {
      const f = parseOrThrow(listSchema, query, 'Tham số không hợp lệ.');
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

    async markRead(userId, rawId) {
      const { id } = parseOrThrow(idSchema, { id: String(rawId ?? '') }, 'ID thông báo không hợp lệ.');
      const repo = repository();
      if (!await repo.markRead(id, userId)) throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Không tìm thấy thông báo.');
      return { notification_id: toNum(id), is_read: true, unread_count: Number(await repo.countUnread(userId)) };
    },

    async markAllRead(userId) {
      const repo = repository();
      const updated = await repo.markAllRead(userId);
      log.operation('UPDATE', 'notification', { action: 'read_all', updated: Number(updated) });
      return { updated: Number(updated), unread_count: 0 };
    },
  };
}
