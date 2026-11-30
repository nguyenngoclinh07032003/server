import { createHmac, randomInt } from 'node:crypto';
import { env } from '../../config/env.js';
import { logger } from '../../shared/utils/logger.js';
import { signupSchema, updateProfileSchema, changePasswordSchema, verifyEmailOtpSchema, deleteOwnAccountSchema } from './auth.validator.js';
import { hashPassword, verifyPassword } from '../../shared/utils/password.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { createUserRepository } from '../users/user.repository.js';
import { toLoginAccount, toPublicProfile } from '../users/user.mapper.js';
import { sendVerificationEmail } from '../../shared/utils/mailer.js';
import { isUniqueViolation } from '../../shared/utils/db-errors.js';
import { parseOrThrow } from '../../shared/utils/validation.js';

// log: logger con gắn nhãn 'AuthService' để biết dòng log đến từ file này.
const log = logger.child('AuthService');

// Bộ lưu mã OTP xác thực Email tạm thời (TTL 5 phút, lưu HMAC-SHA256 của mã, không lưu mã gốc).
// Lưu ý: nằm trong bộ nhớ tiến trình — restart server là mất OTP, và không chia sẻ giữa nhiều instance.
const emailOtpStore = new Map();
// OTP_TTL_MS: thời gian sống của mã = 5 phút, tính bằng mili giây.
const OTP_TTL_MS = 5 * 60 * 1000;
// HMAC với khóa bí mật của server (kèm user_id): mã 6 số không tra ngược được dù lộ bộ lưu.
// hashOtp trả chuỗi hex; so sánh hash thay vì lưu mã thô.
const hashOtp = (userId, otp) =>
  createHmac('sha256', env.JWT_SECRET).update(`email-verify:${userId}:${otp}`).digest('hex');

// Điều phối nghiệp vụ đăng ký tài khoản khách hàng và xác thực Email OTP.
// transaction / repository có giá trị mặc định là bản thật; khi test có thể truyền bản giả vào.
// sendEmail: hàm gửi mail OTP xác thực (test truyền hàm giả để không gửi mail thật).
export function createAuthService({
  transaction = withTransaction, repository = createUserRepository, sendEmail = sendVerificationEmail,
} = {}) {
  return {
      // Cập nhật hồ sơ của chính mình; tài khoản không còn ACTIVE thì trả 401.
      async updateProfile(userId, input) {
        const data = parseInput(updateProfileSchema, input);
        const result = await transaction(async (client) => {
          const users = repository(client);
          const account = await users.findAccountByIdForShare(userId);
          if (!account || account.account_status !== 'ACTIVE')
            throw new AppError(401, 'UNAUTHENTICATED', 'Incorrect password.');
          const profile = await users.updateProfile(userId, data);
          if (!profile) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Profile not found.');
          return toPublicProfile(profile);
        });
        log.operation('UPDATE', 'user_information', { action: 'profile', userId });
        return result;
      },
      // Đổi mật khẩu sau khi kiểm tra mật khẩu hiện tại, rồi đăng xuất mọi phiên.
      // Lưu ý: logoutAll (Redis) chạy trong callback transaction; Redis lỗi thì transaction rollback, mật khẩu không đổi.
      async changePassword(userId, input, sessionService) {
        const data = parseInput(changePasswordSchema, input);
        const passwordHash = await hashPassword(data.new_password);
        await transaction(async (client) => {
          const users = repository(client);
          const account = await users.findCredentialsByUserId(userId);
          if (!account || account.account_status !== 'ACTIVE') {
            throw new AppError(401, 'UNAUTHENTICATED', 'Incorrect password.');
          }
          // Gõ sai mật khẩu hiện tại là lỗi nhập liệu (400): 401 sẽ khiến app/web tưởng phiên hết hạn và đăng xuất.
          if (!(await verifyPassword(data.current_password, account.password_hash))) {
            throw new AppError(400, 'INVALID_CURRENT_PASSWORD', 'The current password is incorrect.');
          }
          await users.updatePassword(userId, passwordHash);
          await sessionService.logoutAll(userId);
        });
        log.auth('PASSWORD_CHANGED', userId, 'all sessions revoked');
      },
      // (App) Khách tự xóa tài khoản: xóa mềm (INACTIVE) + thu hồi mọi phiên. Lịch sử đơn vẫn giữ cho văn phòng.
      // Chỉ CUSTOMER; nhân viên/thợ do ADMIN/MANAGER xử lý ở web. Còn đơn đang xử lý thì chặn.
      async deleteOwnAccount(userId, input, sessionService) {
        const data = parseInput(deleteOwnAccountSchema, input);
        await transaction(async (client) => {
          const users = repository(client);
          const account = await users.findCredentialsByUserId(userId);
          if (!account || account.account_status !== 'ACTIVE') {
            throw new AppError(401, 'UNAUTHENTICATED', 'Incorrect password.');
          }
          // Sai mật khẩu xác nhận: 400 để app không hiểu nhầm là phiên hết hạn.
          if (!(await verifyPassword(data.password, account.password_hash))) {
            throw new AppError(400, 'INVALID_PASSWORD', 'The password is incorrect.');
          }
          if (account.role_code !== 'CUSTOMER') {
            throw new AppError(403, 'FORBIDDEN', 'Only customer accounts can delete themselves. Staff should contact an administrator.');
          }
          if (await users.countOpenCustomerRequests(userId) > 0) {
            throw new AppError(409, 'HAS_OPEN_REQUESTS', 'You still have requests in progress. Complete or cancel them before deleting your account.');
          }
          await users.updateAccountStatus(userId, 'INACTIVE');
          await sessionService.logoutAll(userId);
        });
        log.operation('UPDATE', 'user_account', { action: 'self_delete', userId });
        return { deleted: true };
      },
      // Kiểm tra dữ liệu, băm mật khẩu rồi tạo account/profile trong cùng transaction.
      async signup(input) {
        const { username, email, password, full_name, phone = null, address = null } = parseOrThrow(signupSchema, input, 'Invalid data.', '');
        const passwordHash = await hashPassword(password);
        try {
          const result = await transaction(async (client) => {
            const users = repository(client);
            // Tự gán CUSTOMER; không nhận role/trạng thái từ yêu cầu đăng ký công khai.
            const userId = await users.insertAccount({
              username,
              email,
              passwordHash,
              roleCode: 'CUSTOMER',
            });
            if (!userId)
              throw new AppError(503, 'ROLE_NOT_CONFIGURED', 'The customer role is not configured.');
            await users.insertProfile({
              userId,
              full_name,
              phone: phone || null,
              address: address || null,
            });
            const account = await users.findAccountById(userId);
            return {
              account: toLoginAccount(account),
            };
          });
          log.auth('SIGNUP', result.account?.user_id ?? '-', 'CUSTOMER');
          return result;
        } catch (error) {
          if (isUniqueViolation(error))
            throw new AppError(409, 'ACCOUNT_ALREADY_EXISTS', 'Username or email is already in use.');
          throw error;
        }
      },
      // Lấy email và cờ đã xác thực; không tìm thấy thì trả { email: null, email_verified: false } thay vì lỗi.
      async getEmailVerificationStatus(userId) {
        const users = repository();
        const status = users.getEmailVerificationStatus
          ? await users.getEmailVerificationStatus(userId)
          : null;
        if (!status) {
          return { email: null, email_verified: false };
        }
        return {
          email: status.email,
          email_verified: Boolean(status.email_verified),
        };
      },
      // Sinh OTP 6 số, lưu bản băm (ghi đè OTP cũ của user) rồi gửi mail.
      // Email đã xác thực thì không gửi, trả expires_in = 0.
      // Chỉ báo thành công khi mailer xác nhận { sent: true }. Gửi lỗi (SMTP sai mật khẩu, chưa cấu hình,
      // mất kết nối...) thì xóa mã vừa lưu và trả 503 EMAIL_DELIVERY_FAILED: không để lại mã còn hiệu lực
      // mà khách không bao giờ nhận được, và không ghi log "đã gửi".
      async sendEmailVerificationOtp(userId) {
        const users = repository();
        const status = users.getEmailVerificationStatus
          ? await users.getEmailVerificationStatus(userId)
          : null;
        if (!status || !status.email) {
          throw new AppError(404, 'EMAIL_NOT_FOUND', 'Account email address not found.');
        }
        if (status.email_verified) {
          return {
            email: status.email,
            email_verified: true,
            expires_in: 0,
          };
        }
        const otp = String(randomInt(100000, 1000000));
        const key = String(userId);
        const entry = {
          hash: hashOtp(userId, otp),
          email: status.email,
          expiresAt: Date.now() + OTP_TTL_MS,
          attempts: 0,
        };
        // Lưu trước khi gửi để khách nhập ngay khi mail tới vẫn khớp.
        emailOtpStore.set(key, entry);
        let delivery;
        try {
          delivery = await sendEmail({
            to: status.email,
            otp,
            fullName: status.full_name || status.username,
          });
        } catch (error) {
          // Mailer thật không ném lỗi; phòng hàm gửi khác ném thì coi như gửi thất bại (chỉ giữ tên lỗi).
          delivery = { sent: false, reason: error?.name || 'SEND_FAILED' };
        }
        if (delivery?.sent !== true) {
          // Chỉ xóa đúng mã vừa lưu: một lần gửi lại song song có thể đã ghi mã mới hơn.
          if (emailOtpStore.get(key) === entry) emailOtpStore.delete(key);
          log.auth('EMAIL_VERIFICATION_SEND_FAILED', userId, delivery?.reason || 'NOT_CONFIRMED', { level: 'warn' });
          throw new AppError(503, 'EMAIL_DELIVERY_FAILED', 'The verification email could not be sent. Please try again later.');
        }
        log.auth('EMAIL_VERIFICATION_SENT', userId);
        return {
          email: status.email,
          email_verified: false,
          expires_in: 300,
        };
      },
      // So OTP (nhận field otp hoặc code) rồi đánh dấu email đã xác thực.
      // Lưu ý: sai quá 5 lần hoặc hết hạn thì xóa OTP, khách phải xin mã mới.
      async verifyEmailOtp(userId, input) {
        const parsed = parseInput(verifyEmailOtpSchema, input);
        const otp = parsed.otp || parsed.code;
        const key = String(userId);
        const entry = emailOtpStore.get(key);
        if (!entry || Date.now() > entry.expiresAt) {
          emailOtpStore.delete(key);
          throw new AppError(400, 'OTP_EXPIRED', 'The OTP code has expired or was not sent. Please request a new code.');
        }
        entry.attempts += 1;
        if (entry.attempts > 5) {
          emailOtpStore.delete(key);
          throw new AppError(429, 'OTP_TOO_MANY_ATTEMPTS', 'Too many incorrect OTP attempts (more than 5). Please request a new code.');
        }
        if (entry.hash !== hashOtp(key, otp)) {
          throw new AppError(400, 'OTP_INVALID', 'The OTP code is incorrect.');
        }
        emailOtpStore.delete(key);
        const result = await transaction(async (client) => {
          const users = repository(client);
          const updated = users.markEmailVerified
            ? await users.markEmailVerified(userId)
            : { email: entry.email, email_verified: true };
          return {
            email: updated?.email || entry.email,
            email_verified: true,
          };
        });
        log.auth('EMAIL_VERIFIED', userId);
        return result;
      },
    };
}

// Parse input bằng Zod; sai thì ném 400 VALIDATION_ERROR kèm danh sách field lỗi.
function parseInput(schema, input) {
  return parseOrThrow(schema, input, 'Invalid input.', '');
}
