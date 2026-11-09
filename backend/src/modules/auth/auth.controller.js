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
        message: 'Signed up successfully.',
        data: result,
      });
    }),

    updateProfile: asyncHandler(async (req, res) => {
      const result = await service.updateProfile(req.auth.account.user_id, req.body);
      return success(res, {
        code: 'PROFILE_UPDATED',
        message: 'Profile updated successfully.',
        data: { profile: result },
      });
    }),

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

    emailVerificationStatus: asyncHandler(async (req, res) => {
      const result = await service.getEmailVerificationStatus(req.auth.account.user_id);
      return success(res, {
        code: 'EMAIL_VERIFICATION_STATUS',
        message: 'Email verification status retrieved.',
        data: result,
      });
    }),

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
