// Kho ngữ cảnh request: lấy requestId và userId (người đang thao tác) để ghi vào nhật ký.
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
  // attach: gắn hàm ghi nhật ký (activity-log.service gọi khi server.js khởi động).
  attach(fn) { sink = fn; },
  // detach: gỡ hàm ghi khi tắt server, để không ghi thêm sau khi đóng Redis.
  detach() { sink = null; },
  // emit: gửi một sự kiện (thao tác dữ liệu / đăng nhập) sang nơi lưu nhật ký.
  emit(event) {
    // Chưa gắn bộ ghi -> bỏ qua.
    if (!sink) return;
    // context: ngữ cảnh của request hiện tại (có thể undefined nếu chạy ngoài request).
    const context = RequestContextStore.get();
    // Bộ ghi có thể lỗi (vd. Redis mất kết nối) -> bắt lại ở catch.
    try {
      // Ghi sự kiện kèm: at = thời điểm, actor_id = người thao tác, request_id = mã request (không có thì null).
      sink({ ...event, at: new Date().toISOString(), actor_id: context?.userId ?? null, request_id: context?.requestId ?? null });
    } catch {
      // Bỏ qua: không để nhật ký làm hỏng thao tác chính.
    }
  },
});
