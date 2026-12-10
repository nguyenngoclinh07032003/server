import { z } from 'zod';
import { logger } from '../../shared/utils/logger.js';
import { idParam, pageFields, parseQuery, ymdDate } from '../../shared/utils/validation.js';
import { vnYmd } from '../../shared/utils/vn-date.js';
import { toId } from '../../shared/utils/format.js';
import { ActivitySink } from '../../shared/logger/activity-sink.js';
import { createActivityLogRepository } from './activity-log.repository.js';
import { pageMeta } from '../../shared/utils/response.js';

const log = logger.child('ActivityLog');

// Giữ 5.000 thao tác gần nhất (~1-2 MB trên Redis). Cũ hơn thì xem log server (pino).
export const ACTIVITY_MAX_ENTRIES = 5000;
const FLUSH_MS = 2000;
// Redis lỗi lâu: bộ đệm không phình quá mức này (bỏ dòng cũ nhất).
const MAX_BUFFER = 1000;
const WARN_EVERY_MS = 60 * 1000;
// Sự kiện tự động, rất thường xuyên (làm mới access token ~15 phút / phiên): không phải thao tác của người dùng,
// ghi vào sẽ đẩy trôi nhật ký thật. Các biến thể bất thường (REFRESH_REUSE, REFRESH_REJECTED...) vẫn ghi.
const SKIPPED_AUTH_ACTIONS = new Set(['REFRESH']);

const listSchema = z.object({
  type: z.enum(['OPERATION', 'AUTH']).optional(),
  action: z.string().trim().toUpperCase().regex(/^[A-Z_]{1,40}$/, 'Invalid action.').optional(),
  entity: z.string().trim().regex(/^[a-z_]{1,60}$/, 'Invalid entity.').optional(),
  actor_id: idParam.optional(),
  // Lọc theo ngày VN của thời điểm ghi (gồm cả hai đầu).
  from: ymdDate.optional(),
  to: ymdDate.optional(),
  ...pageFields({ defaultLimit: 50 }),
}).strict().refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'from must not be after to.', path: ['to'] });

/**
 * Nhật ký thao tác cho ADMIN: mọi log.operation (tạo / sửa / xóa thành công) và log.auth
 * (đăng nhập, đăng xuất, khóa tài khoản, đổi quyền...). Không ghi lượt xem.
 *
 * Ghi nhẹ: logger chỉ đẩy vào bộ đệm trong RAM (không chờ I/O); cứ FLUSH_MS gửi một lô lên Redis
 * bằng một MULTI (LPUSH + LTRIM). Redis lỗi thì bỏ lô đó và cảnh báo (tối đa 1 lần / phút):
 * nhật ký không bao giờ làm chậm hay hỏng thao tác chính.
 */
export function createActivityLogService({
  repository = createActivityLogRepository(),
  maxEntries = ACTIVITY_MAX_ENTRIES,
  flushMs = FLUSH_MS,
  maxBuffer = MAX_BUFFER,
} = {}) {
  let buffer = [];
  let timer = null;
  let flushing = null;
  let lastWarnAt = 0;

  // Nhận một dòng từ logger, đẩy vào bộ đệm RAM (đầy thì bỏ dòng cũ nhất); bỏ qua REFRESH.
  function record(entry) {
    if (entry.type === 'AUTH' && SKIPPED_AUTH_ACTIONS.has(entry.action)) return;
    buffer.push(entry);
    if (buffer.length > maxBuffer) buffer.shift();
  }

  // Gửi bộ đệm hiện tại lên Redis thành một lô. Đang có lô chạy thì trả lại promise đó (không gửi chồng).
  // Lưu ý: lô ghi lỗi bị bỏ luôn, không đưa lại vào bộ đệm.
  function flush() {
    if (flushing) return flushing;
    if (!buffer.length) return Promise.resolve();
    const batch = buffer;
    buffer = [];
    flushing = repository.append(batch, maxEntries)
      .catch((error) => {
        if (Date.now() - lastWarnAt >= WARN_EVERY_MS) {
          lastWarnAt = Date.now();
          log.warn('Could not write activity log batch', { entries: batch.length, error: error.message });
        }
      })
      .finally(() => { flushing = null; });
    return flushing;
  }

  return {
    record,
    flush,

    // Gắn vào logger và bật hẹn giờ ghi lô (gọi một lần ở server.js).
    start() {
      ActivitySink.attach(record);
      timer = setInterval(flush, flushMs);
      timer.unref();
    },

    // Tắt server: tháo khỏi logger, ghi nốt phần còn trong bộ đệm.
    async stop() {
      ActivitySink.detach();
      clearInterval(timer);
      timer = null;
      await flushing;
      await flush();
    },

    // GET /admin/activity-logs — mới nhất trước. Không lọc: đọc đúng trang (LRANGE);
    // có lọc (kể cả from/to theo ngày VN): quét tối đa maxEntries dòng trong RAM.
    async list(query) {
      const q = parseQuery(listSchema, query);
      const offset = (q.page - 1) * q.limit;
      const filtered = q.type || q.action || q.entity || q.actor_id || q.from || q.to;
      const dayOf = (e) => vnYmd(new Date(e.at));
      let items;
      let total;
      if (filtered) {
        const all = (await repository.range(0, maxEntries - 1)).filter((e) =>
          (!q.type || e.type === q.type) && (!q.action || e.action === q.action)
          && (!q.entity || e.entity === q.entity) && (!q.actor_id || String(e.actor_id) === q.actor_id)
          && (!q.from || dayOf(e) >= q.from) && (!q.to || dayOf(e) <= q.to));
        total = all.length;
        items = all.slice(offset, offset + q.limit);
      } else {
        [items, total] = await Promise.all([repository.range(offset, offset + q.limit - 1), repository.count()]);
      }

      const ids = [...new Set(items.flatMap((e) => [e.actor_id, e.subject_id]).filter((v) => v != null).map(String))];
      const users = new Map((await repository.findUsers(ids)).map((u) => [String(u.user_id), u]));
      // ID -> { user_id, full_name, role_code }; tài khoản không còn tìm thấy thì tên/role null.
      const person = (id) => {
        if (id == null) return null;
        const u = users.get(String(id));
        return { user_id: toId(id), full_name: u?.full_name ?? null, role_code: u?.role_code ?? null };
      };

      return {
        items: items.map((e) => ({
          at: e.at,
          type: e.type,
          action: e.action,
          entity: e.entity ?? null,
          level: e.level ?? 'info',
          // null = hệ thống (tác vụ định kỳ, webhook) hoặc chưa đăng nhập (đăng nhập sai).
          actor: person(e.actor_id),
          // AUTH: tài khoản bị tác động (có thể khác người thao tác, ví dụ ADMIN khóa tài khoản khác).
          subject: person(e.subject_id),
          detail: e.detail ?? null,
          meta: e.meta ?? null,
          request_id: e.request_id ?? null,
        })),
        pagination: pageMeta(q, Number(total)),
        retention: { max_entries: maxEntries },
      };
    },
  };
}
