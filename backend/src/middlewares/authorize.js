import { AppError } from '../utils/app-error.js';

// Dùng sau authenticate; role lấy từ tài khoản hiện tại trong DB.
export function requireRole(roleCode) {
  return (req, _res, next) => {
    if (!req.auth?.account) return next(new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.'));
    if (req.auth.account.role?.role_code !== roleCode) {
      return next(new AppError(403, 'FORBIDDEN', 'Chỉ ' + roleCode + ' có quyền quản trị tài khoản.'));
    }
    next();
  };
}
