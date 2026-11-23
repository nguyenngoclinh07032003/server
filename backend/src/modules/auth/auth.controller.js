// Bọc hàm async: lỗi service ném ra được chuyển về error-handler chung (trả JSON lỗi chuẩn).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm xóa cookie chứa refresh token trên trình duyệt (dùng khi đổi mật khẩu / xóa tài khoản).
import { clearRefreshCookie } from './refresh-cookie.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';

// Điều phối các yêu cầu xác thực và thông tin người dùng.
// service: auth.service (nghiệp vụ tài khoản); sessionService: dùng để thu hồi mọi phiên đăng nhập.
export function createAuthController(service, sessionService) {
  // Trả về một object gồm các hàm xử lý; auth.routes.js gắn từng hàm vào một đường dẫn API.
  return {
    // POST /auth/signup: tạo tài khoản khách hàng mới.
    signup: asyncHandler(async (req, res) => {
      // result = { account: { user_id, username, role } } của tài khoản vừa tạo (service tự kiểm tra req.body).
      const result = await service.signup(req.body);
      // Trả kết quả cho app/web.
      return success(res, {
        // 201 = "đã tạo mới" (chuẩn HTTP khi tạo bản ghi).
        status: 201,
        // Mã kết quả để app phân biệt các trường hợp, không phụ thuộc câu chữ message.
        code: 'ACCOUNT_CREATED',
        // Câu thông báo cho người đọc.
        message: 'Signed up successfully.',
        // Dữ liệu tài khoản vừa tạo.
        data: result,
      });
    }),

    // PATCH /auth/me/profile: người dùng tự sửa hồ sơ của mình.
    updateProfile: asyncHandler(async (req, res) => {
      // req.auth.account.user_id = id tài khoản lấy từ token đã xác thực (không tin id do app gửi lên).
      // result = hồ sơ sau khi sửa (đã lọc chỉ còn trường được phép công khai).
      const result = await service.updateProfile(req.auth.account.user_id, req.body);
      // Trả hồ sơ mới để app cập nhật màn hình ngay.
      return success(res, {
        // Mã kết quả: cập nhật hồ sơ thành công.
        code: 'PROFILE_UPDATED',
        // Câu thông báo cho người đọc.
        message: 'Profile updated successfully.',
        // Bọc trong { profile } để cùng dạng với các API hồ sơ khác.
        data: { profile: result },
      });
    }),

    // POST /auth/change-password: đổi mật khẩu rồi đăng xuất khỏi mọi thiết bị.
    changePassword: asyncHandler(async (req, res) => {
      // Service kiểm tra mật khẩu cũ, lưu mật khẩu mới (đã băm) và thu hồi mọi phiên qua sessionService.
      await service.changePassword(req.auth.account.user_id, req.body, sessionService);
      // Phiên đã bị thu hồi nên xóa luôn refresh cookie trên trình duyệt hiện tại.
      clearRefreshCookie(res);
      // Báo thành công; không có data vì người dùng phải đăng nhập lại.
      return success(res, {
        // Mã kết quả: đổi mật khẩu thành công.
        code: 'PASSWORD_CHANGED',
        // Nhắc người dùng đăng nhập lại trên mọi thiết bị.
        message: 'Password changed successfully. Please log in again on all devices.',
      });
    }),

    // (App) Khách tự xóa tài khoản.
    // DELETE /auth/me: khách nhập lại mật khẩu để xác nhận.
    deleteOwnAccount: asyncHandler(async (req, res) => {
      // result = { deleted: true }; service chuyển tài khoản sang INACTIVE và thu hồi mọi phiên.
      const result = await service.deleteOwnAccount(req.auth.account.user_id, req.body, sessionService);
      // Xóa refresh cookie (nếu gọi từ web) vì phiên không còn hiệu lực.
      clearRefreshCookie(res);
      // Báo cho app biết tài khoản đã bị xóa để app quay về màn đăng nhập.
      return success(res, { code: 'ACCOUNT_DELETED', message: 'Account deleted.', data: result });
    }),

    // GET /auth/email-verification/status: hỏi email đã xác thực chưa.
    emailVerificationStatus: asyncHandler(async (req, res) => {
      // result = { email, email_verified } của tài khoản đang đăng nhập.
      const result = await service.getEmailVerificationStatus(req.auth.account.user_id);
      // Trả trạng thái để app quyết định có bắt xác thực email trước khi đặt lịch không.
      return success(res, {
        // Mã kết quả: lấy trạng thái xác thực email.
        code: 'EMAIL_VERIFICATION_STATUS',
        // Câu thông báo cho người đọc.
        message: 'Email verification status retrieved.',
        // { email, email_verified }.
        data: result,
      });
    }),

    // POST /auth/email-verification/send: gửi mã OTP 6 số tới email của tài khoản.
    sendEmailVerificationOtp: asyncHandler(async (req, res) => {
      // result = { email, email_verified, expires_in } (expires_in = số giây mã còn hiệu lực).
      const result = await service.sendEmailVerificationOtp(req.auth.account.user_id);
      // Trả kết quả; câu thông báo đổi theo việc email đã xác thực từ trước hay vừa gửi mã.
      return success(res, {
        // Mã kết quả: đã xử lý yêu cầu gửi OTP.
        code: 'EMAIL_OTP_SENT',
        // Email đã xác thực rồi thì không gửi mã, chỉ báo "đã xác thực".
        message: result.email_verified
          // Trường hợp email đã xác thực từ trước.
          ? 'This email address has already been verified.'
          // Trường hợp vừa gửi mã: ghi rõ địa chỉ email đã nhận mã.
          : `A 6-digit OTP verification code has been sent to ${result.email}.`,
        // { email, email_verified, expires_in }.
        data: result,
      });
    }),

    // POST /auth/email-verification/verify: người dùng nhập mã OTP để xác thực email.
    verifyEmailOtp: asyncHandler(async (req, res) => {
      // req.body chứa otp (hoặc code); result = { email, email_verified: true } nếu mã đúng.
      const result = await service.verifyEmailOtp(req.auth.account.user_id, req.body);
      // Báo xác thực thành công (mã sai/hết hạn thì service đã ném lỗi trước đó).
      return success(res, {
        // Mã kết quả: email đã được xác thực.
        code: 'EMAIL_VERIFIED',
        // Câu thông báo cho người đọc.
        message: 'Email address verified successfully.',
        // { email, email_verified: true }.
        data: result,
      });
    }),
  };
}
