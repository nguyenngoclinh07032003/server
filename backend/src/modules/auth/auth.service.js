// createHmac: tạo mã băm có khóa bí mật (HMAC); randomInt: sinh số ngẫu nhiên an toàn để làm mã OTP.
import { createHmac, randomInt } from 'node:crypto';
// env: cấu hình đọc từ .env; ở đây cần JWT_SECRET làm khóa bí mật khi băm mã OTP.
import { env } from '../../config/env.js';
// logger: bộ ghi log chung (ghi sự kiện đăng ký, đổi mật khẩu... để kiểm tra lại khi cần).
import { logger } from '../../shared/utils/logger.js';
// Các "khuôn" kiểm tra dữ liệu đầu vào (Zod) cho từng API tài khoản.
import { signupSchema, updateProfileSchema, changePasswordSchema, verifyEmailOtpSchema, deleteOwnAccountSchema } from './auth.validator.js';
// hashPassword: băm mật khẩu bằng scrypt (một chiều, không giải ngược); verifyPassword: so mật khẩu với bản băm.
import { hashPassword, verifyPassword } from '../../shared/utils/password.js';
// AppError: lỗi kèm mã HTTP + mã lỗi rõ ràng (401, 404, 409...) để trả về app.
import { AppError } from '../../shared/utils/app-error.js';
// withTransaction: chạy nhiều lệnh DB trong một transaction (lỗi giữa chừng thì hoàn tác toàn bộ).
import { withTransaction } from '../../db/transaction.js';
// Hàm tạo repository tài khoản: nơi duy nhất chứa truy vấn bảng user_account / user_information.
import { createUserRepository } from '../users/user.repository.js';
// Hàm lọc dữ liệu trước khi trả ra ngoài (không lộ password_hash hay trường nội bộ).
import { toLoginAccount, toPublicProfile } from '../users/user.mapper.js';
// Hàm gửi email chứa mã OTP xác thực địa chỉ email.
import { sendVerificationEmail } from '../../shared/utils/mailer.js';

// log: logger con gắn nhãn 'AuthService' để biết dòng log đến từ file này.
const log = logger.child('AuthService');

// Bộ lưu mã OTP xác thực Email tạm thời (TTL 5 phút, lưu SHA-256 hash)
// Map nằm trong bộ nhớ server: khóa = user_id (chuỗi), giá trị = { hash, email, expiresAt, attempts }.
// Lưu ý: khởi động lại server thì các mã đang chờ bị mất, người dùng chỉ cần xin mã mới.
const emailOtpStore = new Map();
// OTP_TTL_MS: thời gian sống của mã = 5 phút, tính bằng mili giây.
const OTP_TTL_MS = 5 * 60 * 1000;
// HMAC với khóa bí mật của server (kèm user_id): mã 6 số không tra ngược được dù lộ bộ lưu.
// hashOtp trả chuỗi hex; so sánh hash thay vì lưu mã thô.
const hashOtp = (userId, otp) =>
  createHmac('sha256', env.JWT_SECRET).update(`email-verify:${userId}:${otp}`).digest('hex');

// Điều phối nghiệp vụ đăng ký tài khoản khách hàng và xác thực Email OTP.
// transaction / repository có giá trị mặc định là bản thật; khi test có thể truyền bản giả vào.
export function createAuthService({ transaction = withTransaction, repository = createUserRepository } = {}) {
  // Trả object gồm các hàm nghiệp vụ; auth.controller.js gọi các hàm này.
  return {
      // Người dùng tự sửa hồ sơ (họ tên, SĐT, ảnh đại diện). userId lấy từ token, input = req.body.
      async updateProfile(userId, input) {
        // data: dữ liệu đã qua kiểm tra khuôn (sai -> lỗi 400 kèm danh sách trường sai).
        const data = parseInput(updateProfileSchema, input);
        // result: hồ sơ sau khi sửa; mọi bước DB chạy trong một transaction.
        const result = await transaction(async (client) => {
          // users: repository gắn với transaction này (mọi truy vấn dùng chung transaction).
          const users = repository(client);
          // account: đọc tài khoản và khóa chia sẻ (FOR SHARE) để trạng thái không bị đổi giữa chừng.
          const account = await users.findAccountByIdForShare(userId);
          // Tài khoản không còn hoặc không ACTIVE (đã khóa/xóa) -> không cho sửa, trả 401.
          if (!account || account.account_status !== 'ACTIVE')
            throw new AppError(401, 'UNAUTHENTICATED', 'Unauthorized.');
          // profile: ghi các trường được phép rồi đọc lại hồ sơ mới.
          const profile = await users.updateProfile(userId, data);
          // Không có dòng hồ sơ (user_information) cho tài khoản này -> 404.
          if (!profile) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Profile not found.');
          // Lọc hồ sơ chỉ còn trường công khai (kèm avatar_url) rồi trả ra ngoài transaction.
          return toPublicProfile(profile);
        });
        // Ghi log SAU khi transaction đã lưu thành công.
        log.operation('UPDATE', 'user_information', { action: 'profile', userId });
        // Trả hồ sơ mới cho controller.
        return result;
      },
      // Đổi mật khẩu: kiểm tra mật khẩu cũ, lưu mật khẩu mới, đăng xuất mọi thiết bị.
      // sessionService được truyền vào để gọi logoutAll (thu hồi mọi phiên trong Redis).
      async changePassword(userId, input, sessionService) {
        // data = { current_password, new_password, confirm_password } đã kiểm tra khuôn.
        const data = parseInput(changePasswordSchema, input);
        // Băm mật khẩu mới TRƯỚC khi mở transaction (scrypt chạy chậm, tránh giữ transaction lâu).
        const passwordHash = await hashPassword(data.new_password);
        // Các bước dưới chạy trong một transaction: lỗi ở bất kỳ bước nào thì mật khẩu cũ giữ nguyên.
        await transaction(async (client) => {
          // users: repository dùng chung transaction.
          const users = repository(client);
          // account: đọc tài khoản kèm password_hash và khóa dòng (FOR UPDATE) để không ai sửa cùng lúc.
          const account = await users.findCredentialsByUserId(userId);
          // Từ chối nếu: không có tài khoản, tài khoản không ACTIVE, hoặc mật khẩu hiện tại sai.
          if (
            !account ||
            account.account_status !== 'ACTIVE' ||
            !(await verifyPassword(data.current_password, account.password_hash))
          ) {
            // Gộp chung một lỗi 401 để không lộ lý do cụ thể.
            throw new AppError(401, 'UNAUTHENTICATED', 'Invalid current password.');
          }
          // Lưu bản băm của mật khẩu mới vào DB.
          await users.updatePassword(userId, passwordHash);
          // Thu hồi mọi phiên đăng nhập; nếu Redis lỗi thì transaction hoàn tác, mật khẩu không đổi.
          await sessionService.logoutAll(userId);
        });
        // Ghi log sự kiện bảo mật (chỉ ghi user_id, không ghi mật khẩu).
        log.auth('PASSWORD_CHANGED', userId, 'all sessions revoked');
      },
      // (App) Khách tự xóa tài khoản: xóa mềm (INACTIVE) + thu hồi mọi phiên. Lịch sử đơn vẫn giữ cho văn phòng.
      // Chỉ CUSTOMER; nhân viên/thợ do ADMIN/MANAGER xử lý ở web. Còn đơn đang xử lý thì chặn.
      async deleteOwnAccount(userId, input, sessionService) {
        // data = { password } đã kiểm tra khuôn.
        const data = parseInput(deleteOwnAccountSchema, input);
        // Mọi bước trong một transaction: lỗi giữa chừng thì tài khoản vẫn còn nguyên.
        await transaction(async (client) => {
          // users: repository dùng chung transaction.
          const users = repository(client);
          // account: đọc tài khoản kèm password_hash và role_code (khóa dòng để tránh sửa đồng thời).
          const account = await users.findCredentialsByUserId(userId);
          // Không có tài khoản / không ACTIVE / nhập sai mật khẩu -> 401.
          if (!account || account.account_status !== 'ACTIVE' || !(await verifyPassword(data.password, account.password_hash))) {
            // Báo sai mật khẩu.
            throw new AppError(401, 'UNAUTHENTICATED', 'Incorrect password.');
          }
          // Chỉ tài khoản khách hàng được tự xóa; nhân viên/thợ phải nhờ quản trị viên.
          if (account.role_code !== 'CUSTOMER') {
            // 403 = có đăng nhập nhưng không được phép làm việc này.
            throw new AppError(403, 'FORBIDDEN', 'Only customer accounts can delete themselves. Staff should contact an administrator.');
          }
          // Đếm đơn còn đang xử lý (chưa hoàn thành, chưa hủy); còn đơn thì không cho xóa.
          if (await users.countOpenCustomerRequests(userId) > 0) {
            // 409 = xung đột trạng thái: phải hoàn thành hoặc hủy đơn trước.
            throw new AppError(409, 'HAS_OPEN_REQUESTS', 'You still have requests in progress. Complete or cancel them before deleting your account.');
          }
          // Xóa mềm: chỉ đổi trạng thái sang INACTIVE, dữ liệu đơn cũ vẫn giữ.
          await users.updateAccountStatus(userId, 'INACTIVE');
          // Thu hồi mọi phiên để mọi thiết bị đang đăng nhập bị đăng xuất ngay.
          await sessionService.logoutAll(userId);
        });
        // Ghi log thao tác tự xóa tài khoản sau khi transaction thành công.
        log.operation('UPDATE', 'user_account', { action: 'self_delete', userId });
        // Báo cho controller biết đã xóa xong.
        return { deleted: true };
      },
      // Kiểm tra dữ liệu, băm mật khẩu rồi tạo account/profile trong cùng transaction.
      async signup(input) {
        // parsed: kết quả kiểm tra khuôn đăng ký; safeParse không ném lỗi mà trả { success, data | error }.
        const parsed = signupSchema.safeParse(input);
        // Dữ liệu sai khuôn -> trả lỗi 400 kèm danh sách từng trường sai để app hiện dưới ô nhập.
        if (!parsed.success)
          throw new AppError(
            // Mã HTTP 400 = dữ liệu gửi lên không hợp lệ.
            400,
            // Mã lỗi chung cho lỗi kiểm tra dữ liệu.
            'VALIDATION_ERROR',
            // Câu thông báo chung.
            'Invalid data.',
            // Đổi từng lỗi của Zod thành { field, message } (field = tên trường, vd. "email").
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        // Lấy từng trường đã chuẩn hóa; phone/address không gửi thì mặc định null.
        const { username, email, password, full_name, phone = null, address = null } = parsed.data;
        // Băm mật khẩu bằng scrypt trước khi lưu (DB không bao giờ chứa mật khẩu thật).
        const passwordHash = await hashPassword(password);
        // try/catch để đổi lỗi "trùng username/email" của DB thành lỗi 409 dễ hiểu.
        try {
          // result: tạo tài khoản + hồ sơ trong cùng một transaction (lỗi thì không tạo gì cả).
          const result = await transaction(async (client) => {
            // users: repository dùng chung transaction.
            const users = repository(client);
            // Tự gán CUSTOMER; không nhận role/trạng thái từ yêu cầu đăng ký công khai.
            // userId: id tài khoản mới do PostgreSQL tự sinh (null nếu chưa có vai trò CUSTOMER trong DB).
            const userId = await users.insertAccount({
              username,
              email,
              // Chỉ lưu bản băm, không lưu mật khẩu gốc.
              passwordHash,
              roleCode: 'CUSTOMER',
            });
            // Không tạo được vì DB thiếu vai trò CUSTOMER (lỗi cấu hình) -> 503.
            if (!userId)
              throw new AppError(503, 'ROLE_NOT_CONFIGURED', 'The customer role is not configured.');
            // Tạo dòng hồ sơ (user_information) gắn với tài khoản vừa tạo.
            await users.insertProfile({
              userId,
              full_name,
              // Chuỗi rỗng cũng đổi thành null để DB không lưu "".
              phone: phone || null,
              address: address || null,
            });
            // account: đọc lại tài khoản vừa tạo (kèm vai trò) để trả cho app.
            const account = await users.findAccountById(userId);
            // Chỉ trả thông tin tối thiểu (user_id, username, role) qua mapper.
            return {
              account: toLoginAccount(account),
            };
          });
          // Ghi log sự kiện đăng ký (chỉ ghi user_id, không ghi email/SĐT).
          log.auth('SIGNUP', result.account?.user_id ?? '-', 'CUSTOMER');
          // Trả { account } cho controller.
          return result;
        } catch (error) {
          // 23505 = mã lỗi PostgreSQL "vi phạm UNIQUE": username hoặc email đã có người dùng.
          if (error.name === 'SequelizeUniqueConstraintError' || error.code === '23505')
            throw new AppError(409, 'ACCOUNT_ALREADY_EXISTS', 'Username or email is already in use.');
          // Lỗi khác thì ném tiếp cho error-handler chung.
          throw error;
        }
      },
      // Cho biết email của tài khoản đã được xác thực chưa.
      async getEmailVerificationStatus(userId) {
        // users: repository không cần transaction (chỉ đọc).
        const users = repository();
        // status = { user_id, username, email, email_verified }; repository giả khi test có thể thiếu hàm này.
        const status = users.getEmailVerificationStatus
          ? await users.getEmailVerificationStatus(userId)
          : null;
        // Không đọc được -> coi như chưa có email và chưa xác thực.
        if (!status) {
          return { email: null, email_verified: false };
        }
        // Trả email và trạng thái (Boolean() để chắc chắn là true/false).
        return {
          email: status.email,
          email_verified: Boolean(status.email_verified),
        };
      },
      // Tạo mã OTP 6 số, lưu bản băm vào bộ nhớ và gửi mã qua email.
      async sendEmailVerificationOtp(userId) {
        // users: repository chỉ đọc, không cần transaction.
        const users = repository();
        // status: email và trạng thái xác thực hiện tại của tài khoản.
        const status = users.getEmailVerificationStatus
          ? await users.getEmailVerificationStatus(userId)
          : null;
        // Tài khoản không có email -> không có chỗ gửi mã, trả 404.
        if (!status || !status.email) {
          throw new AppError(404, 'EMAIL_NOT_FOUND', 'Account email address not found.');
        }
        // Email đã xác thực rồi -> không gửi mã nữa, báo luôn (expires_in = 0).
        if (status.email_verified) {
          return {
            email: status.email,
            email_verified: true,
            expires_in: 0,
          };
        }
        // otp: mã ngẫu nhiên 6 chữ số (từ 100000 đến 999999), đổi sang chuỗi.
        const otp = String(randomInt(100000, 1000000));
        // Lưu theo user_id; mã mới ghi đè mã cũ và đặt lại số lần nhập sai.
        emailOtpStore.set(String(userId), {
          // hash: bản băm của mã (không lưu mã thô).
          hash: hashOtp(userId, otp),
          // email: địa chỉ đã gửi mã, dùng làm dự phòng khi trả kết quả xác thực.
          email: status.email,
          // expiresAt: thời điểm hết hạn = bây giờ + 5 phút.
          expiresAt: Date.now() + OTP_TTL_MS,
          // attempts: số lần đã nhập mã, bắt đầu từ 0.
          attempts: 0,
        });
        // Gửi email chứa mã OTP (mã thô chỉ xuất hiện trong email).
        await sendVerificationEmail({
          to: status.email,
          otp,
          // Tên hiển thị trong email: họ tên nếu có, không thì dùng username.
          fullName: status.full_name || status.username,
        });
        // Ghi log đã gửi mã (không ghi mã, không ghi email).
        log.auth('EMAIL_VERIFICATION_SENT', userId);
        // expires_in: 300 giây = 5 phút, app dùng để hiện đồng hồ đếm ngược.
        return {
          email: status.email,
          email_verified: false,
          expires_in: 300,
        };
      },
      // Kiểm tra mã OTP người dùng nhập; đúng thì đánh dấu email đã xác thực trong DB.
      async verifyEmailOtp(userId, input) {
        // parsed = { otp?, code? } đã kiểm tra là 6 chữ số.
        const parsed = parseInput(verifyEmailOtpSchema, input);
        // otp: lấy mã ở trường otp, không có thì lấy ở trường code.
        const otp = parsed.otp || parsed.code;
        // key: user_id dạng chuỗi, đúng kiểu khóa đã dùng khi lưu vào emailOtpStore.
        const key = String(userId);
        // entry: mã đang chờ của tài khoản này (undefined nếu chưa gửi mã).
        const entry = emailOtpStore.get(key);
        // Chưa gửi mã hoặc mã đã quá 5 phút -> xóa và báo hết hạn.
        if (!entry || Date.now() > entry.expiresAt) {
          // Dọn mã cũ khỏi bộ nhớ.
          emailOtpStore.delete(key);
          // 400 OTP_EXPIRED: người dùng cần xin mã mới.
          throw new AppError(400, 'OTP_EXPIRED', 'The OTP code has expired or was not sent. Please request a new code.');
        }
        // Tăng số lần nhập (tính cả lần này) để chặn đoán mò.
        entry.attempts += 1;
        // Quá 5 lần -> hủy mã, bắt xin mã mới.
        if (entry.attempts > 5) {
          // Xóa mã để không đoán tiếp được nữa.
          emailOtpStore.delete(key);
          // 429 = thử quá nhiều lần.
          throw new AppError(429, 'OTP_TOO_MANY_ATTEMPTS', 'Too many incorrect OTP attempts (more than 5). Please request a new code.');
        }
        // Băm mã vừa nhập rồi so với bản băm đã lưu; khác nhau -> mã sai.
        if (entry.hash !== hashOtp(key, otp)) {
          // 400 OTP_INVALID; số lần đã tăng ở trên nên vẫn bị tính lượt.
          throw new AppError(400, 'OTP_INVALID', 'The OTP code is incorrect.');
        }
        // Mã đúng -> xóa ngay để mã chỉ dùng được một lần.
        emailOtpStore.delete(key);
        // result: cập nhật DB trong transaction và trả trạng thái mới.
        const result = await transaction(async (client) => {
          // users: repository dùng chung transaction.
          const users = repository(client);
          // updated: đặt email_verified = TRUE rồi đọc lại; repository giả (test) thiếu hàm thì dùng giá trị dự phòng.
          const updated = users.markEmailVerified
            ? await users.markEmailVerified(userId)
            : { email: entry.email, email_verified: true };
          // Trả email (ưu tiên giá trị trong DB) và trạng thái đã xác thực.
          return {
            email: updated?.email || entry.email,
            email_verified: true,
          };
        });
        // Ghi log sự kiện xác thực email thành công.
        log.auth('EMAIL_VERIFIED', userId);
        // Trả { email, email_verified: true } cho controller.
        return result;
      },
    };
}

// Hàm dùng chung: kiểm tra input theo schema (khuôn Zod); sai thì ném lỗi 400, đúng thì trả dữ liệu đã chuẩn hóa.
function parseInput(schema, input) {
  // result: { success: true, data } hoặc { success: false, error }.
  const result = schema.safeParse(input);
  // Sai khuôn -> ném lỗi 400 VALIDATION_ERROR kèm danh sách { field, message }.
  if (!result.success)
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Invalid input.',
      // Mỗi lỗi Zod đổi thành { field: tên trường, message: lý do }.
      result.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    );
  // Đúng khuôn -> trả dữ liệu đã được trim/chuẩn hóa (không phải input gốc).
  return result.data;
}
