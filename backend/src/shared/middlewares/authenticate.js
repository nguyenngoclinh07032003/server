import { logContext } from '../utils/logger.js';
import { asyncHandler } from '../utils/async-handler.js';
import { AppError } from '../utils/app-error.js';
// Đọc Bearer token, xác thực phiên và gắn tài khoản hiện tại vào req.auth.
export function authenticate(sessionService) {
  return asyncHandler(async (req, _res, next) => {
    // Chỉ lọc ký tự/độ dài; chữ ký và hạn của JWT do sessionService.authenticate kiểm tra.
    const match = (req.headers.authorization ?? '').match(/^Bearer ([A-Za-z0-9_.-]{1,2048})$/);
    if (!match) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    req.auth = { account: await sessionService.authenticate(match[1]), token: match[1] };
    const context = logContext.getStore();
    if (context) context.userId = req.auth.account.user_id;
    next();
  });
}

// Logout hỗ trợ Bearer hoặc refresh cookie; Bearer có mặt phải được xác thực.
export function authenticateIfBearer(sessionService) {
  const verify = authenticate(sessionService);
  return (req, res, next) => req.headers.authorization ? verify(req, res, next) : next();
}
