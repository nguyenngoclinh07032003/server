// Bọc hàm async: lỗi 429 (hoặc lỗi Redis) ném ra được chuyển về error-handler chung.
import { asyncHandler } from '../utils/async-handler.js';

// Giới hạn tần suất thao tác của người đã đăng nhập (đặt SAU authenticate). Đếm theo user_id trong Redis
// qua sessionService.allowUserAction; vượt giới hạn -> 429 TOO_MANY_REQUESTS.
// Session service giả trong unit test không có allowUserAction thì bỏ qua (service thật luôn có).
// action: tên thao tác cần giới hạn, vd. 'change-password', 'upload', 'redeem-points' (xem auth.routes.js, uploads.routes.js).
export function limitUserAction(sessionService, action) {
  // Trả về middleware (trạm kiểm tra trước controller) chạy cho mỗi request.
  return asyncHandler(async (req, _res, next) => {
    // Chỉ đếm khi sessionService có hàm allowUserAction (bản thật); dấu ?. tránh lỗi khi sessionService rỗng.
    if (typeof sessionService?.allowUserAction === 'function') {
      // Tăng bộ đếm của user này trong Redis; vượt mức cho phép thì hàm này ném lỗi 429.
      await sessionService.allowUserAction(action, req.auth.account.user_id);
    }
    // Chưa vượt giới hạn -> cho đi tiếp.
    next();
  });
}
