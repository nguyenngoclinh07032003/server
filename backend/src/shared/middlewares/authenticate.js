import { RequestContextStore } from '../context/request-context.js';
import { asyncHandler } from '../utils/async-handler.js';
import { AppError } from '../utils/app-error.js';
import { defaultPermissionsForRole } from '../constants/permissions.js';

/**
 * Quyền của tài khoản cho request hiện tại.
 *
 * sessionService thật luôn có permissionsFor() (Redis/PostgreSQL). Nhánh dự phòng chỉ dành
 * cho sessionService giả được inject trong test: dùng ma trận mặc định - đúng bộ dữ liệu
 * migration seed - để test route không phải dựng Redis/DB chỉ để có quyền.
 */
// Lấy danh sách mã quyền của tài khoản; export để realtime.gateway.js (kết nối socket) dùng lại.
export async function loadPermissions(sessionService, account) {
  if (typeof sessionService.permissionsFor === 'function') return sessionService.permissionsFor(account);
  if (Array.isArray(account.permissions)) return account.permissions;
  return defaultPermissionsForRole(account.role?.role_code);
}

// Đọc Bearer token, xác thực phiên, gắn tài khoản và quyền hiện tại vào req.auth.
// Middleware = "trạm kiểm tra" chạy trước controller; sessionService là nơi kiểm tra token (JWT + Redis).
export function authenticate(sessionService) {
  return asyncHandler(async (req, _res, next) => {
    // Đã xác thực ở middleware trước trong cùng request (router.use + route): không đọc lại.
    if (req.auth?.account && req.auth.permissions) return next();
    // Chỉ lọc ký tự/độ dài; chữ ký và hạn của JWT do sessionService.authenticate kiểm tra.
    const match = (req.headers.authorization ?? '').match(/^Bearer ([A-Za-z0-9_.-]{1,2048})$/);
    if (!match) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    const account = await sessionService.authenticate(match[1]);
    req.auth = { account, token: match[1] };
    RequestContextStore.setUser(account.user_id);
    req.auth.permissions = new Set(await loadPermissions(sessionService, account));
    next();
  });
}

// API đọc công khai: không có token hoặc token hết hạn/sai thì coi như khách (req.auth trống);
// lỗi khác (Redis/DB 503) vẫn trả lỗi, không cho request đi tiếp.
export function authenticateOptional(sessionService) {
  const verify = authenticateIfBearer(sessionService);
  return (req, res, next) => verify(req, res, (error) => {
    if (error?.status !== 401) return next(error);
    req.auth = undefined;
    return next();
  });
}

// Logout hỗ trợ Bearer hoặc refresh cookie; Bearer có mặt phải được xác thực.
export function authenticateIfBearer(sessionService) {
  const verify = authenticate(sessionService);
  return (req, res, next) => req.headers.authorization ? verify(req, res, next) : next();
}
