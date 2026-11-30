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
        message: 'Đã đăng ký tài khoản.',
        data: result,
      });
    }),

    // Cập nhật hồ sơ của chính người đang đăng nhập (user_id lấy từ token).
    updateProfile: asyncHandler(async (req, res) => {
      const result = await service.updateProfile(req.auth.account.user_id, req.body);
      return success(res, {
        code: 'PROFILE_UPDATED',
        message: 'Đã cập nhật hồ sơ.',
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
        message: 'Đã đổi mật khẩu. Vui lòng đăng nhập lại trên tất cả thiết bị.',
      });
    }),

    // (App) Khách tự xóa tài khoản.
    deleteOwnAccount: asyncHandler(async (req, res) => {
      const result = await service.deleteOwnAccount(req.auth.account.user_id, req.body, sessionService);
      clearRefreshCookie(res);
      return success(res, { code: 'ACCOUNT_DELETED', message: 'Đã xóa tài khoản.', data: result });
    }),

    // Trả email và cờ đã xác thực email hay chưa.
    emailVerificationStatus: asyncHandler(async (req, res) => {
      const result = await service.getEmailVerificationStatus(req.auth.account.user_id);
      return success(res, {
        code: 'EMAIL_VERIFICATION_STATUS',
        message: 'Đã lấy trạng thái xác thực email.',
        data: result,
      });
    }),

    // Gửi OTP xác thực email; email đã xác thực thì không gửi, chỉ báo lại trạng thái.
    sendEmailVerificationOtp: asyncHandler(async (req, res) => {
      const result = await service.sendEmailVerificationOtp(req.auth.account.user_id);
      return success(res, {
        code: 'EMAIL_OTP_SENT',
        message: result.email_verified
          ? 'Địa chỉ email này đã được xác thực.'
          : `Đã gửi mã OTP xác thực gồm 6 chữ số đến ${result.email}.`,
        data: result,
      });
    }),

    // Kiểm tra OTP và đánh dấu email đã xác thực.
    verifyEmailOtp: asyncHandler(async (req, res) => {
      const result = await service.verifyEmailOtp(req.auth.account.user_id, req.body);
      return success(res, {
        code: 'EMAIL_VERIFIED',
        message: 'Đã xác thực địa chỉ email.',
        data: result,
      });
    }),
  };
}
