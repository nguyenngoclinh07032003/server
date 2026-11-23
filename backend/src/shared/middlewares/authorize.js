// Lớp lỗi chuẩn của dự án (mang mã HTTP + mã lỗi) để trả 401/403 cho app.
import { AppError } from '../utils/app-error.js';
// Logger chung của backend: dùng để ghi lại lần bị từ chối quyền (chỉ ghi log, không báo app).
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
  // Gọi mà quên truyền mã quyền là lỗi lập trình -> báo ngay lúc khởi động server, tránh route mở toang.
  if (codes.length === 0) throw new TypeError('requirePermission needs at least one permission code');
  // Trả về middleware (trạm kiểm tra trước controller) mà Express gọi cho mỗi request.
  return (req, _res, next) => {
    // Chưa qua authenticate (không có tài khoản) -> 401.
    if (!req.auth?.account) return next(unauthenticated());
    // granted: tập quyền của người gọi; thiếu thì dùng tập rỗng để không bị lỗi khi gọi .has().
    const granted = req.auth.permissions ?? new Set();
    // missing: các mã quyền yêu cầu mà người gọi KHÔNG có.
    const missing = codes.filter((code) => !granted.has(code));
    // Thiếu dù chỉ một mã -> từ chối.
    if (missing.length > 0) {
      // Ghi log cảnh báo kèm vai trò và đường dẫn để admin tra; không gửi danh sách này cho app.
      log.warn(`Permission denied: missing ${missing.join(', ')} on ${req.method} ${req.baseUrl}${req.path}`, {
        // role: mã vai trò của người gọi (vd. CUSTOMER) để biết ai bị chặn.
        role: req.auth.account.role?.role_code,
      });
      // Trả 403 qua error-handler chung.
      return next(forbidden());
    }
    // Đủ quyền -> cho đi tiếp.
    next();
  };
}

/**
 * Như requirePermission nhưng chỉ cần MỘT trong các mã (OR). Dùng khi một endpoint phục vụ
 * nhiều mức quyền; phạm vi dữ liệu theo từng quyền do service giới hạn (xem hasPermission).
 */
export function requireAnyPermission(...codes) {
  // Không truyền mã nào là lỗi lập trình -> báo ngay khi khởi động.
  if (codes.length === 0) throw new TypeError('requireAnyPermission needs at least one permission code');
  // Middleware chạy cho mỗi request.
  return (req, _res, next) => {
    // Chưa đăng nhập -> 401.
    if (!req.auth?.account) return next(unauthenticated());
    // Tập quyền của người gọi (rỗng nếu chưa nạp).
    const granted = req.auth.permissions ?? new Set();
    // .some: chỉ cần có ít nhất một mã; không có mã nào -> từ chối.
    if (!codes.some((code) => granted.has(code))) {
      // Ghi log các mã cần có (một trong số đó) + đường dẫn, chỉ để admin tra.
      log.warn(`Permission denied: needs one of ${codes.join(', ')} on ${req.method} ${req.baseUrl}${req.path}`, {
        // Vai trò của người bị chặn.
        role: req.auth.account.role?.role_code,
      });
      // Trả 403.
      return next(forbidden());
    }
    // Có ít nhất một quyền -> đi tiếp.
    next();
  };
}

// Kiểm tra quyền không chặn request: dùng cho API công khai trả thêm dữ liệu nội bộ khi có quyền.
// Truyền nhiều mã: chỉ cần có MỘT mã (OR), như requireAnyPermission.
export function hasPermission(req, ...codes) {
  // Trả true/false: đã đăng nhập VÀ có ít nhất một mã; Boolean() ép kết quả về đúng kiểu true/false.
  return Boolean(req.auth?.account && codes.some((code) => req.auth.permissions?.has(code)));
}

/**
 * Chặn theo vai trò. Chỉ còn dùng cho DANH TÍNH, không dùng để phân quyền chức năng: ví dụ
 * app khách hàng cần đúng tài khoản CUSTOMER để có hồ sơ khách. Phân quyền chức năng dùng
 * requirePermission để sửa được qua ma trận quyền.
 */
// ...roleCodes: danh sách mã vai trò được phép, vd. requireAnyRole('CUSTOMER') ở loyalty.routes.js.
export function requireAnyRole(...roleCodes) {
  // Middleware chạy cho mỗi request.
  return (req, _res, next) => {
    // Chưa đăng nhập -> 401.
    if (!req.auth?.account) return next(unauthenticated());
    // Vai trò của người gọi không nằm trong danh sách -> 403.
    if (!roleCodes.includes(req.auth.account.role?.role_code)) return next(forbidden());
    // Đúng vai trò -> đi tiếp.
    next();
  };
}
