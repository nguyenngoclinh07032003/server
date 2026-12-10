import { logger, elapsedMs, RequestContextStore } from '../../shared/utils/logger.js';
import { randomBytes, createHash, createHmac, randomInt } from 'node:crypto';
import { createSessionRepository } from './session.repository.js';
import { createUserRepository } from '../users/user.repository.js';
import { createPermissionRepository } from '../roles/permission.repository.js';
import { verifyPassword, hashPassword, needsRehash } from '../../shared/utils/password.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { withTransaction } from '../../db/transaction.js';
import { toPublicAccount } from '../users/user.mapper.js';
import { toSessionResult } from './session.mapper.js';
import { loginSchema, forgotPasswordSchema, resetPasswordSchema } from './auth.validator.js';
import { sendPasswordResetEmail } from '../../shared/utils/mailer.js';
import { signJwt, verifyJwt } from '../../shared/utils/jwt.js';
import { env } from '../../config/env.js';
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
  // Thời gian ân hạn (giây) khi refresh token vừa xoay bị gửi lại (2 tab / app mất response); 0 = tắt.
  refreshReuseGraceSeconds = env.REFRESH_REUSE_GRACE_SECONDS,
} = {}) {
  let dummyHash;
  // Mã OTP chỉ có 10^6 giá trị nên băm bằng HMAC với khóa bí mật của server (kèm user_id),
  // người đọc được Redis cũng không tra ngược được mã.
  const resetCodeHash = (userId, code) =>
    createHmac('sha256', jwtSecret).update(`password-reset:${userId}:${code}`).digest('hex');
  // Khóa đếm login sai theo tài khoản: HMAC của identifier đã chuẩn hóa (trim + chữ thường ở loginSchema),
  // Redis không chứa email/SĐT/username thô.
  const loginIdentifierHash = (identifier) =>
    createHmac('sha256', jwtSecret).update(`login-identifier:${identifier}`).digest('hex');
  // Access token là JWT HS256 (sub, role, jti ngẫu nhiên); refresh token vẫn là 32 byte ngẫu nhiên.
  // Redis vẫn lưu hash của access token nên logout/BL thu hồi được ngay, không chờ JWT hết hạn.
  function tokens(user) {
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
      if (error instanceof AppError) throw error;
      log.auth('SESSION_STORAGE_FAILED', '-', 'redis_unavailable', { level: 'error', meta: { err: error } });
      throw new AppError(503, 'SESSION_UNAVAILABLE', 'Service temporarily unavailable. Please try again later.');
    }
  }
  return {
      // Giới hạn số lần thử, kiểm tra mật khẩu/trạng thái rồi tạo nhóm phiên mới.
      async login(input, ip = 'unknown') {
        const started = process.hrtime.bigint();
        const { identifier, password } = parseInput(loginSchema, input);
        log.step('check-rate-limit');
        const ipHash = digest(ip);
        const identifierHash = loginIdentifierHash(identifier);
        // Kiểm tra + giữ chỗ nguyên tử TRƯỚC khi băm mật khẩu (chặn gửi song song vượt giới hạn); đúng mật khẩu thì
        // trả lại lượt nên chỉ lần sai còn bị đếm (theo IP, theo tài khoản + IP và tổng theo tài khoản — xem
        // LOGIN_LIMITS; một IP đơn lẻ không khóa được tài khoản của người khác).
        // Cùng một lỗi 429 dù identifier có tồn tại hay không để không lộ tài khoản.
        await sessionOperation(async () => {
          if (!(await sessions.allowLogin(ipHash, identifierHash))) {
            log.auth('LOGIN_RATE_LIMITED', '-', undefined, { level: 'warn' });
            throw new AppError(429, 'LOGIN_RATE_LIMIT', 'Too many login attempts. Please try again later.');
          }
        });
        // Không ghi identifier: người dùng gõ email/SĐT vào đó (PII, AGENTS.md §5).
        log.step('find-user');
        const user = await users.findCredentialsByIdentifier(identifier);
        log.step('verify-password');
        // Vẫn kiểm mật khẩu (với hash giả) khi tài khoản không tồn tại để giảm chênh lệch thời gian phản hồi.
        // Hash giả chỉ tạo (một lần) khi thật sự cần, không tốn thêm một lần băm ở lần đăng nhập đầu của tài khoản có thật.
        const valid = await verifyPassword(password, user?.password_hash
          ?? (await (dummyHash ??= hashPassword(randomBytes(24).toString('hex')))));
        // allowLogin đã giữ chỗ 1 lượt (tính như 1 lần sai) trước khi băm; mật khẩu đúng thì trả lại lượt đó,
        // kể cả tài khoản bị khóa / ngừng hoạt động (người gọi đã chứng minh là chủ tài khoản).
        if (user && valid) await sessionOperation(() => sessions.releaseLoginAttempt(ipHash, identifierHash));
        if (!user || !valid || user.account_status !== 'ACTIVE') {
          log.auth('LOGIN_FAILED', user?.user_id ?? '-',
            !user ? 'unknown_user' : !valid ? 'invalid_password' : `account_${String(user.account_status).toLowerCase()}`,
            { level: 'warn' });
          // Không tồn tại / sai mật khẩu: gộp một lỗi để không lộ tài khoản nào có thật.
          if (!user || !valid) {
            throw new AppError(401, 'UNAUTHENTICATED', 'Incorrect username or password.');
          }
          // Mật khẩu đã đúng nên báo rõ trạng thái tài khoản (người gọi đã chứng minh là chủ tài khoản).
          if (user.account_status === 'LOCKED') {
            throw new AppError(403, 'ACCOUNT_LOCKED', 'This account is locked. Please contact an administrator.');
          }
          throw new AppError(403, 'ACCOUNT_INACTIVE', 'This account is inactive. Please contact an administrator.');
        }
        // Hash cũ (scrypt) hoặc khác tham số hiện tại: băm lại bằng Argon2id lúc biết mật khẩu đúng, chạy NỀN
        // (không await) để người dùng không phải chờ thêm. Lỗi chỉ ghi log, lần đăng nhập sau thử lại.
        if (needsRehash(user.password_hash)) {
          hashPassword(password)
            .then((hash) => users.updatePassword(user.user_id, hash))
            .then(() => log.auth('PASSWORD_REHASHED', user.user_id))
            .catch((error) => log.warn(`Failed to rehash password for user ${user.user_id}`, error));
        }
        const pair = tokens(user);
        const familyId = randomBytes(32).toString('hex');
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
        await sessionOperation(async () => {
          if (!(await sessions.allowPasswordResetRequest(digest(ip))))
            throw new AppError(429, 'PASSWORD_RESET_RATE_LIMIT', 'Too many requests. Please try again later.');
        });
        const user = await users.findCredentialsByIdentifier(identifier);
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
        await sessionOperation(async () => {
          if (!(await sessions.allowPasswordResetVerify(digest(ip))))
            throw new AppError(429, 'PASSWORD_RESET_RATE_LIMIT', 'Too many attempts. Please try again later.');
        });
        const user = await users.findCredentialsByIdentifier(identifier);
        if (!user || user.account_status !== 'ACTIVE') throw invalidResetCode();
        const result = await sessionOperation(() =>
          sessions.consumePasswordReset(user.user_id, resetCodeHash(user.user_id, otp), resetCodeMaxAttempts),
        );
        if (result === -1) {
          log.auth('PASSWORD_RESET_LOCKED', user.user_id, `${resetCodeMaxAttempts} wrong codes`, { level: 'warn' });
          throw new AppError(429, 'RESET_CODE_LOCKED', 'Too many incorrect code attempts. Please request a new code.');
        }
        if (result !== 1) throw invalidResetCode();
        const passwordHash = await hashPassword(new_password);
        // Đổi mật khẩu và thu hồi phiên trong cùng transaction (giống changePassword): Redis lỗi thì rollback,
        // mật khẩu cũ giữ nguyên và trả 503; mã đã dùng nên người dùng xin mã mới rồi thử lại.
        await transaction(async (client) => {
          await userRepository(client).updatePassword(user.user_id, passwordHash);
          await sessionOperation(() => sessions.revokeAll(user.user_id));
        });
        log.auth('PASSWORD_RESET', user.user_id, 'all sessions revoked');
        // Mở khóa giới hạn login sai của tài khoản này (mọi identifier: username, email) cho IP vừa đặt lại.
        // Mật khẩu đã đổi xong nên Redis lỗi ở đây chỉ ghi cảnh báo, không trả lỗi.
        const identifiers = [...new Set([identifier, user.username, user.email]
          .filter(Boolean).map((v) => String(v).trim().toLowerCase()))];
        try {
          await sessions.clearLoginAttempts(identifiers.map(loginIdentifierHash), digest(ip));
        } catch (error) {
          log.warn('Could not clear login attempts after password reset', { userId: user.user_id, error: error.message });
        }
      },
      // Kiểm tra lại tài khoản ACTIVE rồi yêu cầu Redis rotation nguyên tử.
      // TTL trả về là thời gian còn lại của nhóm; không gia hạn mốc 7 ngày.
      async refresh(token) {
        if (!validToken(token)) throw unauthorized();
        const previousHash = digest(token);
        const state = await sessionOperation(() => sessions.findRefresh(previousHash));
        if (!state) throw unauthorized();
        const user = await users.findAccountById(state.userId);
        if (!user || user.account_status !== 'ACTIVE') {
          await sessionOperation(() =>
            sessions.revokeFamily(state.familyId, previousHash, 'account_inactive'),
          );
          log.auth('REFRESH_BLOCKED', state.userId, !user ? 'account_deleted' : 'account_inactive', { level: 'warn' });
          throw unauthorized();
        }
        const pair = tokens(user);
        const ttl = await sessionOperation(() =>
          sessions.rotate({
            previousHash,
            refreshHash: digest(pair.refreshToken),
            accessHash: digest(pair.accessToken),
            state,
            accessSeconds,
            graceSeconds: refreshReuseGraceSeconds,
          }),
        );
        if (ttl <= 0) {
          // Dùng lại refresh token đã xoay SAU thời gian ân hạn = dấu hiệu token bị đánh cắp: cả nhóm phiên bị thu hồi.
          // Trong ân hạn, rotate() cấp cặp token mới cùng nhóm nên không vào nhánh này.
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
      async authenticate(token) {
        const claims = verifyJwt(token, jwtSecret);
        if (!claims) throw unauthorized();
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
      // Lưu ý: permissions ở đây đọc thẳng từ DB, không qua cache Redis của access-control.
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
      // Thu hồi nhóm bằng refresh token (cookie trên web, body trên app), dùng được khi access token đã hết hạn.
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
