// Bọc hàm async: lỗi service ném ra được chuyển về error-handler chung (trả JSON lỗi chuẩn).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';
// Các hàm đọc / ghi / xóa cookie chứa refresh token (chỉ dùng cho bản web).
import { readRefreshCookie, setRefreshCookie, clearRefreshCookie } from './refresh-cookie.js';

// Chỉ xuất các trường phiên công khai; refresh token được giữ trong cookie HttpOnly.
// res: đối tượng phản hồi HTTP; code: mã kết quả (LOGIN_SUCCESS...); result: kết quả từ toSessionResult.
function sendTokens(res, code, result) {
  // Tách các phần của kết quả: refreshToken/refreshExpiresIn cho cookie, phần còn lại cho JSON.
  const { refreshToken, refreshExpiresIn, access_token, expires_in, account } = result;
  // Cất refresh token vào cookie HttpOnly (JavaScript trên trang không đọc được) với thời hạn còn lại.
  setRefreshCookie(res, refreshToken, refreshExpiresIn);
  // JSON chỉ có access token, thời hạn và tài khoản; KHÔNG có refresh token.
  return success(res, { code, data: { access_token, expires_in, account } });
}

// (App mobile) Ứng dụng native không có cookie/Origin nên nhận refresh token trong body.
// App phải lưu refresh_token trong kho an toàn của máy (expo-secure-store), không lưu AsyncStorage.
function sendMobileTokens(res, code, result) {
  // Tách các phần của kết quả để đổi tên trường cho đúng kiểu snake_case app đang dùng.
  const { refreshToken, refreshExpiresIn, access_token, expires_in, account } = result;
  // Trả tất cả trong JSON vì app không dùng cookie.
  return success(res, {
    // Mã kết quả (LOGIN_SUCCESS / REFRESH_SUCCESS).
    code,
    // access_token + expires_in: token gọi API (15 phút); refresh_token + refresh_expires_in: token xin token mới.
    data: { access_token, expires_in, refresh_token: refreshToken, refresh_expires_in: refreshExpiresIn, account },
  });
}
// Chỉ lấy đúng trường refresh_token (chuỗi); định dạng (64 hex) do service kiểm tra.
// Không phải chuỗi (thiếu, số, object...) thì trả undefined -> service sẽ báo 401.
const bodyRefreshToken = (req) => (typeof req.body?.refresh_token === 'string' ? req.body.refresh_token : undefined);

// Điều phối các thao tác đăng nhập, làm mới và đăng xuất từ HTTP sang service.
// service: session.service (xử lý token, phiên Redis, giới hạn số lần thử).
export function createSessionController(service) {
  // Trả object gồm các hàm xử lý; auth.routes.js gắn từng hàm vào một đường dẫn API.
  return {
    // Đăng nhập và cấp cookie cho nhóm phiên mới.
    // POST /auth/login (bản web).
    login: asyncHandler(async (req, res) => {
      // req.body = { identifier, password }; req.ip dùng để giới hạn số lần đăng nhập theo IP.
      const result = await service.login(req.body, req.ip);
      // Gửi access token trong JSON, refresh token trong cookie.
      return sendTokens(res, 'LOGIN_SUCCESS', result);
    }),

    // Đổi cặp token; chỉ xóa cookie khi phiên không hợp lệ, giữ lại nếu dịch vụ tạm lỗi.
    // POST /auth/refresh (bản web).
    refresh: asyncHandler(async (req, res) => {
      // try/catch để xử lý riêng trường hợp lỗi rồi mới ném tiếp.
      try {
        // Đọc refresh token từ cookie, đổi lấy cặp token mới (token cũ hết hiệu lực).
        const result = await service.refresh(readRefreshCookie(req));
        // Ghi cookie mới + trả access token mới.
        return sendTokens(res, 'REFRESH_SUCCESS', result);
      } catch (error) {
        // 401 = phiên hỏng/hết hạn/bị thu hồi -> xóa cookie để trình duyệt không gửi token hỏng nữa.
        if (error.status ===  401) clearRefreshCookie(res);
        // Ném lỗi tiếp để error-handler trả JSON lỗi (503 thì cookie vẫn giữ để thử lại sau).
        throw error;
      }
    }),

    // (App mobile) Đăng nhập: cùng luồng xác thực, giới hạn và phiên Redis như web; token trả trong body.
    // POST /auth/mobile/login.
    mobileLogin: asyncHandler(async (req, res) => {
      // Dùng chung hàm login với web: kiểm tra mật khẩu, giới hạn theo IP, tạo nhóm phiên mới.
      const result = await service.login(req.body, req.ip);
      // Khác web ở chỗ: trả cả refresh_token trong JSON.
      return sendMobileTokens(res, 'LOGIN_SUCCESS', result);
    }),

    // (App mobile) Đổi cặp token bằng refresh token trong body; token cũ hết hiệu lực (xoay vòng,
    // dùng lại token cũ -> thu hồi cả nhóm phiên, xử lý trong session.service).
    // POST /auth/mobile/refresh.
    mobileRefresh: asyncHandler(async (req, res) => {
      // Lấy refresh_token app gửi trong body rồi đổi lấy cặp token mới.
      const result = await service.refresh(bodyRefreshToken(req));
      // Trả cặp token mới; app phải lưu đè refresh_token mới, bỏ token cũ.
      return sendMobileTokens(res, 'REFRESH_SUCCESS', result);
    }),

    // (App mobile) Thu hồi nhóm phiên bằng refresh token trong body (dùng được khi access token đã hết hạn).
    // POST /auth/mobile/logout.
    mobileLogout: asyncHandler(async (req, res) => {
      // Thu hồi cả nhóm phiên chứa refresh token này (token sai/hết hạn -> 401).
      await service.logoutRefresh(bodyRefreshToken(req));
      // Báo đăng xuất thành công; app xóa token đã lưu trong máy.
      return success(res, { code: 'LOGOUT_SUCCESS', message: 'Logged out.' });
    }),

    // Trả account, profile và permissions của người đang đăng nhập.
    // GET /auth/me.
    me: asyncHandler(async (req, res) => {
      // req.auth.account.user_id = id tài khoản lấy từ token (middleware authenticate đã gắn).
      const result = await service.me(req.auth.account.user_id);
      // data = { account, profile, permissions }.
      return success(res, { data: result });
    }),
    // Chỉ trả hồ sơ đầy đủ của chủ token, không kèm thông tin tài khoản/quyền.
    // GET /auth/profile.
    profile: asyncHandler(async (req, res) => {
      // result = hồ sơ (họ tên, SĐT, địa chỉ, ảnh đại diện...) của chính người gọi.
      const result = await service.profile(req.auth.account.user_id);
      // Trả hồ sơ cho app/web.
      return success(res, { data: result });
    }),

    // Thu hồi nhóm phiên hiện tại bằng Bearer hoặc cookie rồi xóa cookie trên trình duyệt.
    // POST /auth/logout.
    logout: asyncHandler(async (req, res) => {
      // Có req.auth (đã gửi Bearer hợp lệ) -> thu hồi phiên theo access token.
      if (req.auth) await service.logout(req.auth.token);
      // Không có Bearer -> thu hồi theo refresh token trong cookie (khi access token đã hết hạn).
      else await service.logoutRefresh(readRefreshCookie(req));
      // Xóa cookie trên trình duyệt vì phiên đã bị thu hồi.
      clearRefreshCookie(res);
      // Báo đăng xuất thành công.
      return success(res, { code: 'LOGOUT_SUCCESS', message: 'Logged out successfully.' });
    }),

    // Luôn trả cùng thông báo để không tiết lộ tài khoản có tồn tại hay không.
    // POST /auth/forgot-password.
    forgotPassword: asyncHandler(async (req, res) => {
      // req.body = { identifier }; req.ip dùng để giới hạn số lần xin mã theo IP.
      await service.forgotPassword(req.body, req.ip);
      // Trả cùng một câu dù có gửi email hay không (kẻ xấu không dò được tài khoản nào tồn tại).
      return success(res, {
        // Mã kết quả: đã nhận yêu cầu quên mật khẩu.
        code: 'PASSWORD_RESET_REQUESTED',
        // Câu thông báo chung, nhắc mã có hiệu lực 10 phút.
        message: 'If the account exists and has an email, a password reset code has been sent. The code is valid for 10 minutes.',
      });
    }),

    // Đặt lại mật khẩu thành công thì mọi phiên cũ bị thu hồi; xóa cookie trên trình duyệt hiện tại.
    // POST /auth/reset-password.
    resetPassword: asyncHandler(async (req, res) => {
      // req.body = { identifier, otp, new_password, confirm_password }; mã sai/hết hạn thì service ném lỗi.
      await service.resetPassword(req.body, req.ip);
      // Xóa refresh cookie cũ vì mọi phiên đã bị thu hồi.
      clearRefreshCookie(res);
      // Báo thành công, yêu cầu đăng nhập lại bằng mật khẩu mới.
      return success(res, {
        // Mã kết quả: đặt lại mật khẩu thành công.
        code: 'PASSWORD_RESET',
        // Câu thông báo cho người đọc.
        message: 'Password reset successfully. Please log in again.',
      });
    }),

    // Thu hồi các phiên của tài khoản hiện tại và xóa cookie trên trình duyệt.
    // POST /auth/logout-all.
    logoutAll: asyncHandler(async (req, res) => {
      // Thu hồi MỌI nhóm phiên (mọi thiết bị) của tài khoản đang đăng nhập.
      await service.logoutAll(req.auth.account.user_id);
      // Xóa cookie trên trình duyệt hiện tại.
      clearRefreshCookie(res);
      // Báo đã đăng xuất khỏi mọi thiết bị.
      return success(res, { code: 'LOGOUT_ALL_SUCCESS', message: 'Logged out of all devices successfully.' });
    }),
  };
}
