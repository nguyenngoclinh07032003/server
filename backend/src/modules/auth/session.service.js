import { loggedService, logger, errorFields } from '../../shared/utils/logger.js';
import { randomBytes, createHash } from 'node:crypto';
import { createSessionRepository } from './session.repository.js';
import { createUserRepository } from '../users/user.repository.js';
import { createPermissionRepository } from '../roles/permission.repository.js';
import { verifyPassword, hashPassword } from '../../shared/utils/password.js';
import { AppError } from '../../shared/utils/app-error.js';
import { toPublicAccount } from '../users/user.mapper.js';
import { toSessionResult } from './session.mapper.js';
import { loginSchema } from './auth.validator.js';
// Băm token/IP trước khi dùng làm khóa Redis; không lưu token thô.
const digest = (value) => createHash('sha256').update(value).digest('hex');
// Dùng chung thông báo lỗi để không tiết lộ tài khoản hay bước xác thực bị sai.
const unauthorized = () =>
  new AppError(401, 'UNAUTHENTICATED', 'Thông tin đăng nhập hoặc phiên không hợp lệ.');
// Access token sống 15 phút; nhóm refresh hết hạn tuyệt đối sau 7 ngày từ login.
const accessSeconds = 900;
const refreshSeconds = 7 * 24 * 60 * 60;
// Chỉ nhận token dạng 32 byte ngẫu nhiên được biểu diễn bằng 64 ký tự hex.
const validToken = (token) => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
// Sinh độc lập hai token ngẫu nhiên bằng bộ sinh số an toàn của Node.js.
function tokens() {
  return { accessToken: randomBytes(32).toString('hex'), refreshToken: randomBytes(32).toString('hex') };
}
// Xử lý nghiệp vụ đăng nhập, làm mới token và thu hồi phiên.
export function createSessionService({
  sessions = createSessionRepository(),
  users = createUserRepository(),
  permissions = createPermissionRepository(),
} = {}) {
  let dummyHash;
  // Chuyển lỗi Redis thành 503; không bỏ qua xác thực khi dịch vụ phiên gặp sự cố.
  async function sessionOperation(work) {
    try {
      const result = await work();
      return result;
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.error('session.storage_failed', errorFields(error));
      throw new AppError(503, 'SESSION_UNAVAILABLE', 'Dịch vụ phiên chưa sẵn sàng.');
    }
  }
  return loggedService(
    {
      // Giới hạn số lần thử, kiểm tra mật khẩu/trạng thái rồi tạo nhóm phiên mới.
      async login(input, ip = 'unknown') {
        const parsed = loginSchema.safeParse(input);
        if (!parsed.success)
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Dữ liệu không hợp lệ.',
            parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
          );
        const { identifier, password } = parsed.data;
        await sessionOperation(async () => {
          if (!(await sessions.allowLogin(digest(ip))))
            throw new AppError(429, 'LOGIN_RATE_LIMIT', 'Thử đăng nhập quá nhiều lần, vui lòng thử lại sau.');
        });
        const user = await users.findCredentialsByIdentifier(identifier);
        // Vẫn chạy scrypt khi tài khoản không tồn tại để giảm chênh lệch thời gian phản hồi.
        dummyHash ??= hashPassword(randomBytes(24).toString('hex'));
        const valid = await verifyPassword(password, user?.password_hash ?? (await dummyHash));
        if (!user || !valid || user.account_status !== 'ACTIVE') {
          logger.warn('session.login_rejected', {
            userId: user?.user_id,
            reason: !user || !valid ? 'invalid_credentials' : 'account_inactive',
          });
          throw unauthorized();
        }
        const permissionCodes = await permissions.findPermissionsByUserId(user.user_id);
        const pair = tokens();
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
          logger.warn('session.last_login_update_failed', { userId: user.user_id, ...errorFields(error) });
        }
        logger.info('session.created', {
          userId: user.user_id,
          sessionRef: digest(familyId).slice(0, 16),
          expiresIn: refreshSeconds,
        });
        return toSessionResult(pair, user, permissionCodes, refreshSeconds, accessSeconds);
      },
      // Giới hạn số lần đăng ký theo IP trước khi băm mật khẩu.
      async allowSignup(ip = 'unknown') {
        await sessionOperation(async () => {
          if (!(await sessions.allowSignup(digest(ip))))
            throw new AppError(429, 'SIGNUP_RATE_LIMIT', 'Đăng ký quá nhiều lần, vui lòng thử lại sau.');
        });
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
          logger.warn('session.refresh_blocked', {
            userId: state.userId,
            reason: !user ? 'account_deleted' : 'account_inactive',
          });
          throw unauthorized();
        }
        const permissionCodes = await permissions.findPermissionsByUserId(user.user_id);
        const pair = tokens();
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
          logger.warn(ttl < 0 ? 'session.refresh_reuse' : 'session.refresh_rejected', {
            userId: state.userId,
            sessionRef: digest(state.familyId).slice(0, 16),
            reason: ttl < 0 ? 'family_revoked' : 'expired_or_revoked',
          });
          throw unauthorized();
        }
        logger.info('session.rotated', {
          userId: state.userId,
          sessionRef: digest(state.familyId).slice(0, 16),
        });
        return toSessionResult(pair, user, permissionCodes, Math.floor(ttl / 1000), accessSeconds);
      },
      // Kiểm tra phiên/BL rồi đọc lại tài khoản từ DB để áp dụng role và trạng thái hiện tại.
      async authenticate(token) {
        if (!validToken(token)) throw unauthorized();
        const userId = await sessionOperation(() => sessions.find(digest(token)));
        if (!userId) throw unauthorized();
        const user = await users.findAccountById(userId);
        if (!user || user.account_status !== 'ACTIVE') throw unauthorized();
        return toPublicAccount(user);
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
      },
      // Thu hồi nhóm bằng refresh cookie, dùng được khi access token đã hết hạn.
      async logoutRefresh(token) {
        if (!validToken(token)) throw unauthorized();
        const state = await sessionOperation(() => sessions.findRefresh(digest(token)));
        if (!state) throw unauthorized();
        await sessionOperation(() => sessions.revokeFamily(state.familyId, digest(token), 'logout'));
        logger.info('session.revoked', {
          userId: state.userId,
          sessionRef: digest(state.familyId).slice(0, 16),
          reason: 'logout',
        });
      },
      // Đổi generation và đưa các token thuộc phiên cũ của tài khoản vào BL.
      async logoutAll(userId) {
        const revoked = await sessionOperation(() => sessions.revokeAll(userId));
        logger.info('session.all_revoked', { userId });
        return revoked;
      },
    },
    'session',
  );
}
