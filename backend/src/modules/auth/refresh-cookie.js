// env: cấu hình đọc từ file .env (môi trường chạy, danh sách web được phép gọi, kiểu cookie...).
import { env } from '../../config/env.js';
// AppError: lỗi kèm mã HTTP + mã lỗi rõ ràng để error-handler trả JSON chuẩn.
import { AppError } from '../../shared/utils/app-error.js';
// Tên cookie chứa refresh token trên trình duyệt (bản web); app mobile không dùng cookie này.
export const refreshCookieName = 'hrmss_refresh';
// HttpOnly ngăn JavaScript đọc cookie; Secure bảo vệ khi truyền; giới hạn cookie trong các tuyến auth.
const options = {
  // httpOnly: JavaScript trên trang không đọc được cookie -> mã độc chèn vào trang (XSS) không lấy trộm được token.
  httpOnly: true,
  // secure: chỉ gửi cookie qua HTTPS; bật khi .env đặt REFRESH_COOKIE_SECURE=true hoặc khi chạy production.
  secure: env.REFRESH_COOKIE_SECURE === 'true' || env.NODE_ENV === 'production',
  // sameSite: hạn chế trình duyệt gửi kèm cookie khi request xuất phát từ trang web khác (mặc định 'lax').
  sameSite: env.REFRESH_COOKIE_SAME_SITE,
  // path: trình duyệt chỉ gửi cookie khi gọi API dưới /api/v1/auth, không gửi kèm các API khác.
  path: '/api/v1/auth',
};
// Đọc đúng một refresh cookie; từ chối cookie trùng tên để tránh chọn nhầm token.
export function readRefreshCookie(req) {
  // Header Cookie có dạng "a=1; b=2": tách theo dấu ";", bỏ khoảng trắng hai đầu,
  // rồi chỉ giữ các mục bắt đầu bằng "hrmss_refresh=".
  const values = (req.headers.cookie ?? '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(refreshCookieName + '='));
  // Không có, hoặc có từ 2 cookie cùng tên (có thể bị cài cookie giả) -> coi như không có token.
  if (values.length !== 1) return undefined;
  // Cắt bỏ phần "hrmss_refresh=" ở đầu, chỉ trả về giá trị token.
  return values[0].slice(refreshCookieName.length + 1);
}
// Gửi refresh cookie với thời hạn còn lại; Express nhận maxAge theo mili giây.
// token: refresh token thô; seconds: số giây nhóm phiên còn sống (tối đa 7 ngày).
export function setRefreshCookie(res, token, seconds) {
  // Ghi cookie với các tùy chọn bảo mật ở trên, cộng thêm thời hạn (đổi giây sang mili giây).
  res.cookie(refreshCookieName, token, { ...options, maxAge: seconds * 1000 });
}
// Xóa cookie với cùng path và thuộc tính đã dùng khi tạo.
export function clearRefreshCookie(res) {
  // Phải truyền cùng options (nhất là path) thì trình duyệt mới xóa đúng cookie đó.
  res.clearCookie(refreshCookieName, options);
}
// Chống CSRF bằng Origin FE được cấu hình.
// Refresh/logout dùng cookie bắt buộc có Origin; các yêu cầu có Origin khác đều bị từ chối.
export function checkAuthOrigin(req, _res, next) {
  // origin: địa chỉ trang web gửi request (trình duyệt tự gắn); app mobile thường không gửi.
  const origin = req.headers.origin;
  // cookieAuthentication = true khi request dựa vào cookie để xác thực: gọi /refresh,
  // hoặc /logout mà không kèm access token. /mobile/* không tính vì app gửi token trong body.
  const cookieAuthentication = req.path === '/refresh'
    || (req.path === '/logout' && !req.headers.authorization);

  // Không có Origin (app mobile, công cụ test API...).
  if (!origin) {
    // Nhưng request lại dựa vào cookie -> không chắc từ web của mình, từ chối 403.
    if (cookieAuthentication) {
      // next(lỗi) = chuyển lỗi cho error-handler, controller phía sau không chạy.
      return next(new AppError(403, 'ORIGIN_FORBIDDEN', 'Invalid request origin.'));
    }
    // Không dùng cookie thì không có nguy cơ CSRF -> cho đi tiếp.
    return next();
  }

  // Có Origin nhưng không nằm trong danh sách web được phép -> từ chối.
  if (!isAllowedOrigin(origin)) {
    // Trả 403 ORIGIN_FORBIDDEN cho trang web lạ.
    return next(new AppError(403, 'ORIGIN_FORBIDDEN', 'Invalid request origin.'));
  }
  // Origin hợp lệ -> cho request đi tiếp tới controller.
  next();
}
// Chỉ tin các origin FE khai báo trong CORS_ORIGIN; dùng chung cho CORS và kiểm tra CSRF.
export function isAllowedOrigin(origin) {
  // env.CORS_ORIGIN là mảng địa chỉ web được phép (đọc từ .env); có trong mảng thì trả true.
  return env.CORS_ORIGIN.includes(origin);
}
