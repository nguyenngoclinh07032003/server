import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { readRefreshCookie, setRefreshCookie, clearRefreshCookie } from './refresh-cookie.js';

// Chỉ xuất các trường phiên công khai; refresh token được giữ trong cookie HttpOnly.
function sendTokens(res, code, result) {
  const { refreshToken, refreshExpiresIn, access_token, expires_in, account } = result;
  setRefreshCookie(res, refreshToken, refreshExpiresIn);
  return success(res, { code, data: { access_token, expires_in, account } });
}

// Điều phối các thao tác đăng nhập, làm mới và đăng xuất từ HTTP sang service.
export function createSessionController(service) {
  return {
    // Đăng nhập và cấp cookie cho nhóm phiên mới.
    login: asyncHandler(async (req, res) => {
      const result = await service.login(req.body, req.ip);
      return sendTokens(res, 'LOGIN_SUCCESS', result);
    }),

    // Đổi cặp token; chỉ xóa cookie khi phiên không hợp lệ, giữ lại nếu dịch vụ tạm lỗi.
    refresh: asyncHandler(async (req, res) => {
      try {
        const result = await service.refresh(readRefreshCookie(req));
        return sendTokens(res, 'REFRESH_SUCCESS', result);
      } catch (error) {
        if (error.status ===  401) clearRefreshCookie(res);
        throw error;
      }
    }),

    // Trả account, profile và permissions của người đang đăng nhập.
    me: asyncHandler(async (req, res) => {
      const result = await service.me(req.auth.account.user_id);
      return success(res, { data: result });
    }),
    // Chỉ trả hồ sơ đầy đủ của chủ token, không kèm thông tin tài khoản/quyền.
    profile: asyncHandler(async (req, res) => {
      const result = await service.profile(req.auth.account.user_id);
      return success(res, { data: result });
    }),

    // Thu hồi nhóm phiên hiện tại bằng Bearer hoặc cookie rồi xóa cookie trên trình duyệt.
    logout: asyncHandler(async (req, res) => {
      if (req.auth) await service.logout(req.auth.token);
      else await service.logoutRefresh(readRefreshCookie(req));
      clearRefreshCookie(res);
      return success(res, { code: 'LOGOUT_SUCCESS', message: 'Logged out successfully.' });
    }),

    // Luôn trả cùng thông báo để không tiết lộ tài khoản có tồn tại hay không.
    forgotPassword: asyncHandler(async (req, res) => {
      await service.forgotPassword(req.body, req.ip);
      return success(res, {
        code: 'PASSWORD_RESET_REQUESTED',
        message: 'If the account exists and has an email, a password reset code has been sent. The code is valid for 10 minutes.',
      });
    }),

    // Đặt lại mật khẩu thành công thì mọi phiên cũ bị thu hồi; xóa cookie trên trình duyệt hiện tại.
    resetPassword: asyncHandler(async (req, res) => {
      await service.resetPassword(req.body, req.ip);
      clearRefreshCookie(res);
      return success(res, {
        code: 'PASSWORD_RESET',
        message: 'Password reset successfully. Please log in again.',
      });
    }),

    // Thu hồi các phiên của tài khoản hiện tại và xóa cookie trên trình duyệt.
    logoutAll: asyncHandler(async (req, res) => {
      await service.logoutAll(req.auth.account.user_id);
      clearRefreshCookie(res);
      return success(res, { code: 'LOGOUT_ALL_SUCCESS', message: 'Logged out of all devices successfully.' });
    }),
  };
}
