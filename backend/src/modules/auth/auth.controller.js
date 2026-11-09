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

    // (App) Khách tự xóa tài khoản.
    deleteOwnAccount: asyncHandler(async (req, res) => {
      const result = await service.deleteOwnAccount(req.auth.account.user_id, req.body, sessionService);
      clearRefreshCookie(res);
      return success(res, { code: 'ACCOUNT_DELETED', message: 'Đã xóa tài khoản.', data: result });
    }),

    emailVerificationStatus: asyncHandler(async (req, res) => {
      const result = await service.getEmailVerificationStatus(req.auth.account.user_id);
      return success(res, {
        code: 'EMAIL_VERIFICATION_STATUS',
        message: 'Đã lấy trạng thái xác thực Email.',
        data: result,
      });
    }),

    sendEmailVerificationOtp: asyncHandler(async (req, res) => {
      const result = await service.sendEmailVerificationOtp(req.auth.account.user_id);
      return success(res, {
        code: 'EMAIL_OTP_SENT',
        message: result.email_verified
          ? 'Địa chỉ Email này đã được xác thực.'
          : `Đã gửi mã xác thực OTP 6 chữ số tới ${result.email}.`,
        data: result,
      });
    }),

    verifyEmailOtp: asyncHandler(async (req, res) => {
      const result = await service.verifyEmailOtp(req.auth.account.user_id, req.body);
      return success(res, {
        code: 'EMAIL_VERIFIED',
        message: 'Xác thực địa chỉ Email thành công.',
        data: result,
      });
    }),
  };
}
