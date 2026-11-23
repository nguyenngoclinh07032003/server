import { RequestContextStore } from '../context/request-context.js';

/**
 * Điểm nối giữa logger và nơi lưu nhật ký thao tác (Redis, module activity-logs).
 *
 * Logger không import Redis: logger phải chạy được cả khi .env sai (xem AppLogger.bootstrap)
 * và config/redis.js lại import logger. server.js gắn bộ ghi lúc khởi động; chưa gắn
 * (test, script) thì emit là no-op.
 *
 * emit() chạy đồng bộ trong request nên đọc được requestId / userId (người thao tác) của request.
 * Lỗi của bộ ghi bị nuốt: nhật ký không bao giờ được làm hỏng thao tác chính.
 */
// sink: hàm ghi nhật ký thật (do server.js gắn); null = chưa gắn, không ghi gì.
let sink = null;

// Object.freeze: khóa object để không ai ghi đè attach/detach/emit.
export const ActivitySink = Object.freeze({
  attach(fn) { sink = fn; },
  detach() { sink = null; },
  emit(event) {
    if (!sink) return;
    const context = RequestContextStore.get();
    try {
      sink({ ...event, at: new Date().toISOString(), actor_id: context?.userId ?? null, request_id: context?.requestId ?? null });
    } catch {
      // Bỏ qua: không để nhật ký làm hỏng thao tác chính.
    }
  },
});
