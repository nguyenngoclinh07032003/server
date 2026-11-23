import { asyncHandler } from '../utils/async-handler.js';

// Giới hạn tần suất thao tác của người đã đăng nhập (đặt SAU authenticate). Đếm theo user_id trong Redis
// qua sessionService.allowUserAction; vượt giới hạn -> 429 TOO_MANY_REQUESTS.
// Session service giả trong unit test không có allowUserAction thì bỏ qua (service thật luôn có).
// action: tên thao tác cần giới hạn, vd. 'change-password', 'upload', 'redeem-points' (xem auth.routes.js, uploads.routes.js).
export function limitUserAction(sessionService, action) {
  return asyncHandler(async (req, _res, next) => {
    if (typeof sessionService?.allowUserAction === 'function') {
      await sessionService.allowUserAction(action, req.auth.account.user_id);
    }
    next();
  });
}
