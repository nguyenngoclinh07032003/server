import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { readRefreshCookie, setRefreshCookie, clearRefreshCookie } from './refresh-cookie.js';

// Chỉ xuất các trường phiên công khai; refresh token được giữ trong cookie HttpOnly.
function sendTokens(res, code, result) {
  const { refreshToken, refreshExpiresIn, access_token, expires_in, user_id, role, permissions, account } =
    result;
  setRefreshCookie(res, refreshToken, refreshExpiresIn);
  return success(res, { code, data: { access_token, expires_in, user_id, role, permissions, account } });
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
      return success(res, { code: 'LOGOUT_SUCCESS', message: 'Đã đăng xuất.' });
    }),

    // Thu hồi các phiên của tài khoản hiện tại và xóa cookie trên trình duyệt.
    logoutAll: asyncHandler(async (req, res) => {
      await service.logoutAll(req.auth.account.user_id);
      clearRefreshCookie(res);
      return success(res, { code: 'LOGOUT_ALL_SUCCESS', message: 'Đã đăng xuất tất cả thiết bị.' });
    }),
  };
}
