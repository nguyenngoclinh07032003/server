import { asyncHandler } from '../utils/async-handler.js';
import { success } from '../utils/response.js';

// Điều phối các yêu cầu xác thực và thông tin người dùng.
export function createAuthController(service, sessionService) {
  return {
    signup: asyncHandler(async (req, res) => success(res, {
      status: 201, code: 'ACCOUNT_CREATED', message: 'Đăng ký thành công.',
      data: await service.signup(req.validated.body),
    })),

    updateProfile: asyncHandler(async (req, res) => success(res, {
      code: 'PROFILE_UPDATED', message: 'Cập nhật hồ sơ thành công.',
      data: { profile: await service.updateProfile(req.auth.account.user_id, req.validated.body) },
    })),

    changePassword: asyncHandler(async (req, res) => {
      await service.changePassword(req.auth.account.user_id, req.validated.body, sessionService);
      return success(res, {
        code: 'PASSWORD_CHANGED',
        message: 'Đổi mật khẩu thành công. Vui lòng đăng nhập lại trên các thiết bị khác.',
      });
    }),
  };
}
