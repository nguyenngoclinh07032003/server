import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';

// log: logger con mang nhãn 'Authorize' để biết dòng log đến từ file này.
const log = logger.child('Authorize');

// Hàm tạo lỗi 401: chưa đăng nhập. Viết thành hàm để mỗi lần dùng là một lỗi mới.
const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
// Hàm tạo lỗi 403: đã đăng nhập nhưng không có quyền dùng chức năng này.
const forbidden = () => new AppError(403, 'FORBIDDEN', 'You do not have permission to access this feature.');

/**
 * Chặn theo mã quyền (permission_code). Dùng SAU authenticate().
 *
 * Liệt kê nhiều mã = cần ĐỦ TẤT CẢ (AND). Quyền lấy từ req.auth.permissions, do authenticate
 * nạp từ Redis/DB ở CHÍNH request này (không lấy từ token), nên gỡ quyền có hiệu lực ngay.
 *
 * Thiếu quyền nào thì chỉ GHI LOG, không trả về client: nói cho client biết nó thiếu quyền gì
 * là vẽ sẵn bản đồ phân quyền cho kẻ tấn công.
 *
 * Route không gắn requirePermission thì ai đăng nhập cũng vào được - mọi route nghiệp vụ mới
 * PHẢI khai quyền. Ẩn mục menu KHÔNG chặn được gì, endpoint vẫn gọi thẳng được.
 */
// ...codes: nhận bao nhiêu mã quyền cũng được, gom thành một mảng.
export function requirePermission(...codes) {
  if (codes.length === 0) throw new TypeError('requirePermission needs at least one permission code');
  return (req, _res, next) => {
    if (!req.auth?.account) return next(unauthenticated());
    const granted = req.auth.permissions ?? new Set();
    const missing = codes.filter((code) => !granted.has(code));
    if (missing.length > 0) {
      log.warn(`Permission denied: missing ${missing.join(', ')} on ${req.method} ${req.baseUrl}${req.path}`, {
        role: req.auth.account.role?.role_code,
      });
      return next(forbidden());
    }
    next();
  };
}

/**
 * Như requirePermission nhưng chỉ cần MỘT trong các mã (OR). Dùng khi một endpoint phục vụ
 * nhiều mức quyền; phạm vi dữ liệu theo từng quyền do service giới hạn (xem hasPermission).
 */
export function requireAnyPermission(...codes) {
  if (codes.length === 0) throw new TypeError('requireAnyPermission needs at least one permission code');
  return (req, _res, next) => {
    if (!req.auth?.account) return next(unauthenticated());
    const granted = req.auth.permissions ?? new Set();
    if (!codes.some((code) => granted.has(code))) {
      log.warn(`Permission denied: needs one of ${codes.join(', ')} on ${req.method} ${req.baseUrl}${req.path}`, {
        role: req.auth.account.role?.role_code,
      });
      return next(forbidden());
    }
    next();
  };
}

// Kiểm tra quyền không chặn request: dùng cho API công khai trả thêm dữ liệu nội bộ khi có quyền.
// Truyền nhiều mã: chỉ cần có MỘT mã (OR), như requireAnyPermission.
export function hasPermission(req, ...codes) {
  return Boolean(req.auth?.account && codes.some((code) => req.auth.permissions?.has(code)));
}

/**
 * Chặn theo vai trò. Chỉ còn dùng cho DANH TÍNH, không dùng để phân quyền chức năng: ví dụ
 * app khách hàng cần đúng tài khoản CUSTOMER để có hồ sơ khách. Phân quyền chức năng dùng
 * requirePermission để sửa được qua ma trận quyền.
 */
// ...roleCodes: danh sách mã vai trò được phép, vd. requireAnyRole('CUSTOMER') ở loyalty.routes.js.
export function requireAnyRole(...roleCodes) {
  return (req, _res, next) => {
    if (!req.auth?.account) return next(unauthenticated());
    if (!roleCodes.includes(req.auth.account.role?.role_code)) return next(forbidden());
    next();
  };
}
