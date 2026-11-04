import { asyncHandler } from '../../shared/utils/async-handler.js';
import { clearRefreshCookie } from './refresh-cookie.js';
import { success } from '../../shared/utils/response.js';

// Điều phối các yêu cầu xác thực và thông tin người dùng.
export function createAuthController(service, sessionService) {
  return {
    signup: asyncHandler(async (req, res) => {
      const result = await service.signup(req.body);
      return success(res, {
        status: 201,
        code: 'ACCOUNT_CREATED',
        message: 'Đăng ký thành công.',
        data: result,
      });
    }),

    updateProfile: asyncHandler(async (req, res) => {
      const result = await service.updateProfile(req.auth.account.user_id, req.body);
      return success(res, {
        code: 'PROFILE_UPDATED',
        message: 'Cập nhật hồ sơ thành công.',
        data: { profile: result },
      });
    }),

    changePassword: asyncHandler(async (req, res) => {
      await service.changePassword(req.auth.account.user_id, req.body, sessionService);
      clearRefreshCookie(res);
      return success(res, {
        code: 'PASSWORD_CHANGED',
        message: 'Đổi mật khẩu thành công. Vui lòng đăng nhập lại trên tất cả thiết bị.',
      });
    }),
  };
}
