import { asyncHandler } from '../../shared/utils/async-handler.js';
import { clearRefreshCookie } from './refresh-cookie.js';
import { success } from '../../shared/utils/response.js';

// Điều phối các yêu cầu xác thực và thông tin người dùng.
// service: auth.service (nghiệp vụ tài khoản); sessionService: dùng để thu hồi mọi phiên đăng nhập.
export function createAuthController(service, sessionService) {
  return {
    // Đăng ký tài khoản khách hàng công khai, trả 201.
    signup: asyncHandler(async (req, res) => {
      const result = await service.signup(req.body);
      return success(res, {
        status: 201,
        code: 'ACCOUNT_CREATED',
        message: 'Signed up successfully.',
        data: result,
      });
    }),

    // Cập nhật hồ sơ của chính người đang đăng nhập (user_id lấy từ token).
    updateProfile: asyncHandler(async (req, res) => {
      const result = await service.updateProfile(req.auth.account.user_id, req.body);
      return success(res, {
        code: 'PROFILE_UPDATED',
        message: 'Profile updated successfully.',
        data: { profile: result },
      });
    }),

    // Đổi mật khẩu rồi xóa refresh cookie.
    // Lưu ý: service thu hồi mọi phiên, nên mọi thiết bị phải đăng nhập lại.
    changePassword: asyncHandler(async (req, res) => {
      await service.changePassword(req.auth.account.user_id, req.body, sessionService);
      clearRefreshCookie(res);
      return success(res, {
        code: 'PASSWORD_CHANGED',
        message: 'Password changed successfully. Please log in again on all devices.',
      });
    }),

    // (App) Khách tự xóa tài khoản.
    deleteOwnAccount: asyncHandler(async (req, res) => {
      const result = await service.deleteOwnAccount(req.auth.account.user_id, req.body, sessionService);
      clearRefreshCookie(res);
      return success(res, { code: 'ACCOUNT_DELETED', message: 'Account deleted.', data: result });
    }),

    // Trả email và cờ đã xác thực email hay chưa.
    emailVerificationStatus: asyncHandler(async (req, res) => {
      const result = await service.getEmailVerificationStatus(req.auth.account.user_id);
      return success(res, {
        code: 'EMAIL_VERIFICATION_STATUS',
        message: 'Email verification status retrieved.',
        data: result,
      });
    }),

    // Gửi OTP xác thực email; email đã xác thực thì không gửi, chỉ báo lại trạng thái.
    sendEmailVerificationOtp: asyncHandler(async (req, res) => {
      const result = await service.sendEmailVerificationOtp(req.auth.account.user_id);
      return success(res, {
        code: 'EMAIL_OTP_SENT',
        message: result.email_verified
          ? 'This email address has already been verified.'
          : `A 6-digit OTP verification code has been sent to ${result.email}.`,
        data: result,
      });
    }),

    // Kiểm tra OTP và đánh dấu email đã xác thực.
    verifyEmailOtp: asyncHandler(async (req, res) => {
      const result = await service.verifyEmailOtp(req.auth.account.user_id, req.body);
      return success(res, {
        code: 'EMAIL_VERIFIED',
        message: 'Email address verified successfully.',
        data: result,
      });
    }),
  };
}
