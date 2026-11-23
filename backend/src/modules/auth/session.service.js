// logger, elapsedMs, RequestContextStore: ghi log bảo mật, đo thời gian xử lý và đọc ngữ cảnh request hiện tại.
import { logger, elapsedMs, RequestContextStore } from '../../shared/utils/logger.js';
// randomBytes, createHash, createHmac, randomInt: sinh token ngẫu nhiên, băm SHA-256/HMAC và tạo mã OTP 6 chữ số.
import { randomBytes, createHash, createHmac, randomInt } from 'node:crypto';
// createSessionRepository: tầng làm việc với Redis (lưu hash token, Lua script xoay vòng, rate-limit).
import { createSessionRepository } from './session.repository.js';
// createUserRepository: tầng truy vấn bảng user_account / user_information trên PostgreSQL.
import { createUserRepository } from '../users/user.repository.js';
// createPermissionRepository: tầng đọc danh sách mã quyền (permission_code) của tài khoản.
import { createPermissionRepository } from '../roles/permission.repository.js';
// verifyPassword, hashPassword: kiểm tra và băm mật khẩu bằng thuật toán scrypt + salt 16 byte.
import { verifyPassword, hashPassword } from '../../shared/utils/password.js';
// AppError: lớp lỗi HTTP chuẩn của hệ thống.
import { AppError } from '../../shared/utils/app-error.js';
// parseOrThrow: kiểm tra dữ liệu đầu vào theo Zod schema.
import { parseOrThrow } from '../../shared/utils/validation.js';
// withTransaction: chạy nhiều thao tác DB trong cùng một transaction ACID.
import { withTransaction } from '../../db/transaction.js';
// toPublicAccount: lọc bỏ password_hash và các trường nhạy cảm trước khi trả thông tin tài khoản ra ngoài.
import { toPublicAccount } from '../users/user.mapper.js';
// toSessionResult: đóng gói kết quả { access_token, refresh_token, expires_in, user } trả cho client.
import { toSessionResult } from './session.mapper.js';
// Các Zod schema kiểm tra đầu vào cho đăng nhập, quên mật khẩu và đặt lại mật khẩu.
import { loginSchema, forgotPasswordSchema, resetPasswordSchema } from './auth.validator.js';
// sendPasswordResetEmail: gửi email chứa mã OTP đặt lại mật khẩu qua SMTP.
import { sendPasswordResetEmail } from '../../shared/utils/mailer.js';
// signJwt, verifyJwt: ký và xác thực chữ ký JWT HS256 cho access token.
import { signJwt, verifyJwt } from '../../shared/utils/jwt.js';
// env: lấy biến môi trường JWT_SECRET.
import { env } from '../../config/env.js';
// defaultAccessControl: bộ đọc/cache quyền theo vai trò (RBAC).
import { accessControl as defaultAccessControl } from '../roles/access-control.js';
// Băm token/IP trước khi dùng làm khóa Redis; không lưu token thô.
const digest = (value) => createHash('sha256').update(value).digest('hex');
// Dùng chung thông báo lỗi để không tiết lộ tài khoản hay bước xác thực bị sai.
const unauthorized = () =>
  new AppError(401, 'UNAUTHENTICATED', 'Invalid credentials or session.');
// Access token sống 15 phút; nhóm refresh hết hạn tuyệt đối sau 7 ngày từ login.
// Giới hạn theo tài khoản cho thao tác nhạy cảm (app):
//   delete-account / change-password: mỗi lần tốn scrypt + có thể bị dò mật khẩu -> 5 lần / 15 phút.
//   redeem-points: đổi điểm lấy voucher -> 20 lần / 10 phút.
const USER_ACTION_LIMITS = Object.freeze({
  'delete-account': { limit: 5, windowSeconds: 900 },
  'change-password': { limit: 5, windowSeconds: 900 },
  // Gửi OTP email: chống spam hộp thư người khác và "đổi OTP mới để có thêm lượt đoán".
  'email-otp-send': { limit: 3, windowSeconds: 900 },
  // Nhập OTP: chặn đoán dò 6 chữ số qua nhiều mã.
  'email-otp-verify': { limit: 10, windowSeconds: 900 },
  // Tải ảnh: chặn làm đầy kho ảnh (giới hạn 20 ảnh/đơn chỉ tính theo từng đơn).
  upload: { limit: 60, windowSeconds: 600 },
  'redeem-points': { limit: 20, windowSeconds: 600 },
});
// accessSeconds: thời hạn sống của access token (900 giây = 15 phút).
const accessSeconds = 900;
// refreshSeconds: thời hạn sống tối đa của cả nhóm phiên refresh (7 ngày).
const refreshSeconds = 7 * 24 * 60 * 60;
// Refresh token: chỉ nhận dạng 32 byte ngẫu nhiên được biểu diễn bằng 64 ký tự hex.
const validToken = (token) => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
// Mã đặt lại mật khẩu: 6 chữ số, sống 10 phút, sai 5 lần thì hủy mã.
const resetCodeSeconds = 600;
const resetCodeMaxAttempts = 5;
// Một lỗi chung cho mọi trường hợp mã sai/hết hạn/tài khoản không hợp lệ để không lộ tài khoản tồn tại.
const invalidResetCode = () =>
  new AppError(400, 'RESET_CODE_INVALID', 'The password reset code is incorrect or has expired.');
// parseInput: hàm bọc parseOrThrow chuẩn hóa lỗi validation cho các API của session.service.
const parseInput = (schema, input) => parseOrThrow(schema, input, 'Invalid data.', '');
// log: logger con gắn nhãn 'SessionService' để lọc log phiên đăng nhập.
const log = logger.child('SessionService');
// Mã tham chiếu nhóm phiên: 16 ký tự đầu của SHA-256(familyId), không bao giờ ghi familyId thô.
const sessionRef = (familyId) => digest(familyId).slice(0, 16);
// Xử lý nghiệp vụ đăng nhập, làm mới token và thu hồi phiên.
// createSessionService: nhận các dependency (sessions Redis, users DB, permissions, mailer, jwtSecret...) để dễ inject khi test.
export function createSessionService({
  sessions = createSessionRepository(),
  users = createUserRepository(),
  permissions = createPermissionRepository(),
  sendResetEmail = sendPasswordResetEmail,
  jwtSecret = env.JWT_SECRET,
  transaction = withTransaction,
  userRepository = createUserRepository,
  accessControl = defaultAccessControl,
} = {}) {
  // dummyHash: băm giả tạo 1 lần để chạy scrypt cả khi user không tồn tại (chống timing attack).
  let dummyHash;
  // Mã OTP chỉ có 10^6 giá trị nên băm bằng HMAC với khóa bí mật của server (kèm user_id),
  // người đọc được Redis cũng không tra ngược được mã.
  const resetCodeHash = (userId, code) =>
    createHmac('sha256', jwtSecret).update(`password-reset:${userId}:${code}`).digest('hex');
  // Access token là JWT HS256 (sub, role, jti ngẫu nhiên); refresh token vẫn là 32 byte ngẫu nhiên.
  // Redis vẫn lưu hash của access token nên logout/BL thu hồi được ngay, không chờ JWT hết hạn.
  function tokens(user) {
    // iat: thời điểm phát hành tính bằng giây Unix; exp = iat + 900s.
    const iat = Math.floor(Date.now() / 1000);
    const accessToken = signJwt({
      sub: String(user.user_id),
      role: user.role_code || user.role?.role_code || user.role,
      jti: randomBytes(16).toString('hex'),
      iat,
      exp: iat + accessSeconds,
    }, jwtSecret);
    return { accessToken, refreshToken: randomBytes(32).toString('hex') };
  }
  // Chuyển lỗi Redis thành 503; không bỏ qua xác thực khi dịch vụ phiên gặp sự cố.
  async function sessionOperation(work) {
    try {
      const result = await work();
      return result;
    } catch (error) {
      // Nếu đã là AppError nghiệp vụ (401, 429...) thì giữ nguyên ném ra ngoài.
      if (error instanceof AppError) throw error;
      log.auth('SESSION_STORAGE_FAILED', '-', 'redis_unavailable', { level: 'error', meta: { err: error } });
      throw new AppError(503, 'SESSION_UNAVAILABLE', 'Service temporarily unavailable. Please try again later.');
    }
  }
  return {
      // Giới hạn số lần thử, kiểm tra mật khẩu/trạng thái rồi tạo nhóm phiên mới.
      // login: lấy input ({ identifier, password }) và ip client -> kiểm tra rate-limit -> xác thực scrypt -> tạo phiên Redis.
      async login(input, ip = 'unknown') {
        // started: mốc thời gian bắt đầu để đo hiệu năng hàm login.
        const started = process.hrtime.bigint();
        // Lấy identifier (username/email/SĐT) và password sau khi kiểm tra loginSchema.
        const { identifier, password } = parseInput(loginSchema, input);
        log.step('check-rate-limit');
        // Kiểm tra giới hạn số lần đăng nhập theo hash của IP trên Redis.
        await sessionOperation(async () => {
          if (!(await sessions.allowLogin(digest(ip)))) {
            log.auth('LOGIN_RATE_LIMITED', '-', undefined, { level: 'warn' });
            throw new AppError(429, 'LOGIN_RATE_LIMIT', 'Too many login attempts. Please try again later.');
          }
        });
        // Không ghi identifier: người dùng gõ email/SĐT vào đó (PII, AGENTS.md §5).
        log.step('find-user');
        // Tìm bản ghi tài khoản kèm password_hash và role trong PostgreSQL.
        const user = await users.findCredentialsByIdentifier(identifier);
        log.step('verify-password');
        // Vẫn chạy scrypt khi tài khoản không tồn tại để giảm chênh lệch thời gian phản hồi.
        dummyHash ??= hashPassword(randomBytes(24).toString('hex'));
        const valid = await verifyPassword(password, user?.password_hash ?? (await dummyHash));
        // Tài khoản không tồn tại, sai mật khẩu, hoặc đang bị LOCKED/INACTIVE -> trả chung 401.
        if (!user || !valid || user.account_status !== 'ACTIVE') {
          log.auth('LOGIN_FAILED', user?.user_id ?? '-',
            !user ? 'unknown_user' : !valid ? 'invalid_password' : `account_${String(user.account_status).toLowerCase()}`,
            { level: 'warn' });
          throw unauthorized();
        }
        // Sinh cặp accessToken (JWT) + refreshToken (64 hex) và mã nhóm phiên familyId mới.
        const pair = tokens(user);
        const familyId = randomBytes(32).toString('hex');
        // Lưu hash SHA-256 của cả hai token vào Redis với TTL tương ứng.
        await sessionOperation(() =>
          sessions.create({
            accessHash: digest(pair.accessToken),
            refreshHash: digest(pair.refreshToken),
            familyId,
            userId: user.user_id,
            accessSeconds,
            refreshSeconds,
          }),
        );
        // Lỗi ghi last_login_at không được chặn đăng nhập đã tạo phiên thành công.
        try {
          await users.updateLastLogin(user.user_id);
        } catch (error) {
          log.warn(`Failed to update last_login_at for user ${user.user_id}`, error);
        }
        log.auth('LOGIN_SUCCESS', user.user_id, `session ${sessionRef(familyId)}`, {
          meta: { sessionRef: sessionRef(familyId), expiresIn: refreshSeconds } });
        log.performance('SessionService.login', elapsedMs(started));
        // Đóng gói kết quả trả về cho controller (không chứa password_hash).
        return toSessionResult(pair, user, refreshSeconds, accessSeconds);
      },
      // Giới hạn số lần đăng ký theo IP trước khi băm mật khẩu.
      async allowSignup(ip = 'unknown') {
        await sessionOperation(async () => {
          if (!(await sessions.allowSignup(digest(ip)))) {
            log.auth('SIGNUP_RATE_LIMITED', '-', undefined, { level: 'warn' });
            throw new AppError(429, 'SIGNUP_RATE_LIMIT', 'Too many sign-up attempts. Please try again later.');
          }
        });
      },
      // Giới hạn thao tác nhạy cảm theo tài khoản (AGENTS.md 12.5): chống dò mật khẩu và spam.
      // allowUserAction: tra cấu hình limit/windowSeconds trong USER_ACTION_LIMITS theo tên action và userId.
      async allowUserAction(action, userId) {
        const rule = USER_ACTION_LIMITS[action];
        if (!rule) throw new TypeError(`Unknown rate-limited action: ${action}`);
        await sessionOperation(async () => {
          if (!(await sessions.allowUserAction(action, String(userId), rule.limit, rule.windowSeconds)))
            throw new AppError(429, 'TOO_MANY_REQUESTS', 'Too many attempts. Please try again later.');
        });
      },
      // Quên mật khẩu: luôn trả cùng kết quả dù tài khoản có tồn tại hay không.
      // Chỉ tài khoản ACTIVE có email mới được tạo mã và gửi email; Redis chỉ lưu hash của mã.
      async forgotPassword(input, ip = 'unknown') {
        const { identifier } = parseInput(forgotPasswordSchema, input);
        // Kiểm tra rate-limit yêu cầu quên mật khẩu theo IP.
        await sessionOperation(async () => {
          if (!(await sessions.allowPasswordResetRequest(digest(ip))))
            throw new AppError(429, 'PASSWORD_RESET_RATE_LIMIT', 'Too many requests. Please try again later.');
        });
        const user = await users.findCredentialsByIdentifier(identifier);
        // Tài khoản không tồn tại / bị khóa / chưa có email -> kết thúc êm để không lộ thông tin.
        if (!user || user.account_status !== 'ACTIVE' || !user.email) {
          log.auth('PASSWORD_RESET_SKIPPED', user?.user_id ?? '-', !user ? 'not_found' : 'not_eligible');
          return;
        }
        // Vượt giới hạn theo tài khoản thì im lặng bỏ qua để không lộ tài khoản tồn tại.
        const allowed = await sessionOperation(() => sessions.allowPasswordResetForUser(user.user_id));
        if (!allowed) {
          log.auth('PASSWORD_RESET_THROTTLED', user.user_id, undefined, { level: 'warn' });
          return;
        }
        // Sinh mã OTP 6 chữ số ngẫu nhiên và lưu hash HMAC vào Redis (TTL 10 phút).
        const code = String(randomInt(100000, 1000000));
        await sessionOperation(() =>
          sessions.savePasswordReset(user.user_id, resetCodeHash(user.user_id, code), resetCodeSeconds));
        // Gửi email chạy nền: không để thời gian đọc hồ sơ/gửi SMTP làm lộ tài khoản có tồn tại hay không.
        // Mailer không ném lỗi mà trả sent=false (chưa cấu hình SMTP hoặc gửi lỗi) nên phải tự ghi log.
        Promise.resolve()
          .then(async () => {
            const profile = await users.findProfileByUserId(user.user_id);
            return sendResetEmail({ to: user.email, otp: code, fullName: profile?.full_name });
          })
          .then((result) => {
            if (result?.sent === false)
              log.auth('PASSWORD_RESET_EMAIL_FAILED', user.user_id, result.reason, { level: 'error' });
          })
          .catch((error) => log.auth('PASSWORD_RESET_EMAIL_FAILED', user.user_id, error?.name, {
            level: 'error', meta: { err: error } }));
        log.auth('PASSWORD_RESET_REQUESTED', user.user_id);
      },
      // Đặt lại mật khẩu bằng mã OTP: mã dùng một lần, sai 5 lần thì hủy; thành công thì thu hồi mọi phiên.
      async resetPassword(input, ip = 'unknown') {
        const { identifier, otp, new_password } = parseInput(resetPasswordSchema, input);
        // Kiểm tra rate-limit nhập OTP theo IP.
        await sessionOperation(async () => {
          if (!(await sessions.allowPasswordResetVerify(digest(ip))))
            throw new AppError(429, 'PASSWORD_RESET_RATE_LIMIT', 'Too many attempts. Please try again later.');
        });
        const user = await users.findCredentialsByIdentifier(identifier);
        if (!user || user.account_status !== 'ACTIVE') throw invalidResetCode();
        // Kiểm tra và tiêu thụ mã OTP nguyên tử trên Redis (trả 1 = đúng, -1 = quá 5 lần sai, 0 = sai/hết hạn).
        const result = await sessionOperation(() =>
          sessions.consumePasswordReset(user.user_id, resetCodeHash(user.user_id, otp), resetCodeMaxAttempts),
        );
        if (result === -1) {
          log.auth('PASSWORD_RESET_LOCKED', user.user_id, `${resetCodeMaxAttempts} wrong codes`, { level: 'warn' });
          throw new AppError(429, 'RESET_CODE_LOCKED', 'Too many incorrect code attempts. Please request a new code.');
        }
        if (result !== 1) throw invalidResetCode();
        // Băm mật khẩu mới bằng scrypt rồi cập nhật DB + thu hồi toàn bộ phiên cũ trong cùng transaction.
        const passwordHash = await hashPassword(new_password);
        // Đổi mật khẩu và thu hồi phiên trong cùng transaction (giống changePassword): Redis lỗi thì rollback,
        // mật khẩu cũ giữ nguyên và trả 503; mã đã dùng nên người dùng xin mã mới rồi thử lại.
        await transaction(async (client) => {
          await userRepository(client).updatePassword(user.user_id, passwordHash);
          await sessionOperation(() => sessions.revokeAll(user.user_id));
        });
        log.auth('PASSWORD_RESET', user.user_id, 'all sessions revoked');
      },
      // Kiểm tra lại tài khoản ACTIVE rồi yêu cầu Redis rotation nguyên tử.
      // TTL trả về là thời gian còn lại của nhóm; không gia hạn mốc 7 ngày.
      async refresh(token) {
        // Từ chối ngay nếu refresh token không đúng định dạng 64 ký tự hex.
        if (!validToken(token)) throw unauthorized();
        // previousHash: SHA-256 của refresh token cũ dùng để tra trên Redis.
        const previousHash = digest(token);
        const state = await sessionOperation(() => sessions.findRefresh(previousHash));
        if (!state) throw unauthorized();
        // Đọc lại tài khoản từ DB để chắc chắn chưa bị khóa/xóa kể từ lúc đăng nhập.
        const user = await users.findAccountById(state.userId);
        if (!user || user.account_status !== 'ACTIVE') {
          await sessionOperation(() =>
            sessions.revokeFamily(state.familyId, previousHash, 'account_inactive'),
          );
          log.auth('REFRESH_BLOCKED', state.userId, !user ? 'account_deleted' : 'account_inactive', { level: 'warn' });
          throw unauthorized();
        }
        // Sinh cặp token mới và gọi Lua script sessions.rotate() để đổi nguyên tử trên Redis.
        const pair = tokens(user);
        const ttl = await sessionOperation(() =>
          sessions.rotate({
            previousHash,
            refreshHash: digest(pair.refreshToken),
            accessHash: digest(pair.accessToken),
            state,
            accessSeconds,
          }),
        );
        if (ttl <= 0) {
          // Dùng lại refresh token đã xoay = dấu hiệu token bị đánh cắp: cả nhóm phiên bị thu hồi.
          log.auth(ttl < 0 ? 'REFRESH_REUSE' : 'REFRESH_REJECTED', state.userId,
            `session ${sessionRef(state.familyId)} ${ttl < 0 ? 'family_revoked' : 'expired_or_revoked'}`,
            { level: 'warn', meta: { sessionRef: sessionRef(state.familyId) } });
          throw unauthorized();
        }
        log.auth('REFRESH', state.userId, `session ${sessionRef(state.familyId)}`,
          { meta: { sessionRef: sessionRef(state.familyId) } });
        return toSessionResult(pair, user, Math.floor(ttl / 1000), accessSeconds);
      },
      // Kiểm tra phiên/BL rồi đọc lại tài khoản từ DB để áp dụng role và trạng thái hiện tại.
      // authenticate: middleware xác thực gọi cho mọi request có Bearer token -> kiểm tra chữ ký JWT -> kiểm tra Redis -> đọc DB.
      async authenticate(token) {
        const claims = verifyJwt(token, jwtSecret);
        if (!claims) throw unauthorized();
        // Đối chiếu hash access token trên Redis (đảm bảo chưa bị logout/thu hồi) và khớp user_id với claims.sub.
        const userId = await sessionOperation(() => sessions.find(digest(token)));
        if (!userId || String(userId) !== claims.sub) throw unauthorized();
        const user = await users.findAccountById(userId);
        if (!user || user.account_status !== 'ACTIVE') throw unauthorized();
        return toPublicAccount(user);
      },
      // Quyền của tài khoản cho request hiện tại (authenticate middleware gọi): theo role, cache Redis.
      permissionsFor(account) {
        return accessControl.forRole(account?.role?.role_code);
      },
      // Trả toàn bộ account/profile công khai qua mapper và quyền hiện tại của chủ Bearer.
      async me(userId) {
        const data = await users.findOwnProfileByUserId(userId);
        if (!data) throw unauthorized();
        const permissionCodes = await permissions.findPermissionsByUserId(userId);
        return { ...data, permissions: permissionCodes };
      },
      // Endpoint hồ sơ chỉ trả các trường user_information đã được public mapper lọc.
      async profile(userId) {
        const data = await users.findOwnProfileByUserId(userId);
        if (!data) throw unauthorized();
        return data.profile;
      },
      // Thu hồi nhóm phiên hiện tại thông qua hash của access token.
      async logout(token) {
        await sessionOperation(() => sessions.remove(digest(token)));
        log.auth('LOGOUT', RequestContextStore.get()?.userId ?? '-', 'bearer');
      },
      // Thu hồi nhóm bằng refresh cookie, dùng được khi access token đã hết hạn.
      async logoutRefresh(token) {
        if (!validToken(token)) throw unauthorized();
        const state = await sessionOperation(() => sessions.findRefresh(digest(token)));
        if (!state) throw unauthorized();
        await sessionOperation(() => sessions.revokeFamily(state.familyId, digest(token), 'logout'));
        log.auth('LOGOUT', state.userId, `session ${sessionRef(state.familyId)} refresh_cookie`,
          { meta: { sessionRef: sessionRef(state.familyId) } });
      },
      // Đổi generation và đưa các token thuộc phiên cũ của tài khoản vào BL.
      async logoutAll(userId) {
        const revoked = await sessionOperation(() => sessions.revokeAll(userId));
        log.auth('LOGOUT_ALL', userId);
        return revoked;
      },
  };
}
