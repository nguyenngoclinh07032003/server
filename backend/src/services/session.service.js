import { loggedService, logger, errorFields } from '../utils/logger.js';
import { randomBytes, createHash } from 'node:crypto';
import { createSessionRepository } from '../repositories/session.repository.js';
import { createUserRepository } from '../repositories/user.repository.js';
import { verifyPassword, hashPassword } from '../utils/password.js';
import { AppError } from '../utils/app-error.js';
import { toPublicAccount } from '../mappers/user.mapper.js';
import { toSessionResult } from '../mappers/session.mapper.js';
// Băm token/IP trước khi dùng làm khóa Redis; không lưu token thô.
const digest = value => createHash('sha256').update(value).digest('hex');
// Dùng chung thông báo lỗi để không tiết lộ tài khoản hay bước xác thực bị sai.
const unauthorized = () => new AppError(401, 'UNAUTHENTICATED', 'Thông tin đăng nhập hoặc phiên không hợp lệ.');
// Access token sống 15 phút; nhóm refresh hết hạn tuyệt đối sau 7 ngày từ login.
const accessSeconds = 900;
const refreshSeconds = 7 * 24 * 60 * 60;
// Chỉ nhận token dạng 32 byte ngẫu nhiên được biểu diễn bằng 64 ký tự hex.
const validToken = token => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
// Sinh độc lập hai token ngẫu nhiên bằng bộ sinh số an toàn của Node.js.
function tokens() {
  return { accessToken: randomBytes(32).toString('hex'), refreshToken: randomBytes(32).toString('hex') };
}
// Xử lý nghiệp vụ đăng nhập, làm mới token và thu hồi phiên.
export function createSessionService({ sessions = createSessionRepository(), users = createUserRepository() } = {}) {
  let dummyHash;
  // Chuyển lỗi Redis thành 503; không bỏ qua xác thực khi dịch vụ phiên gặp sự cố.
  async function sessionOperation(work) {
    try { return await work(); }
    catch (error) { if (error instanceof AppError) throw error;
      logger.error('session.storage_failed', errorFields(error));
      throw new AppError(503, 'SESSION_UNAVAILABLE', 'Dịch vụ phiên chưa sẵn sàng.'); }
  }
  return loggedService({
    // Giới hạn số lần thử, kiểm tra mật khẩu/trạng thái rồi tạo nhóm phiên mới.
    async login({ identifier, password }, ip = 'unknown') {
      await sessionOperation(async () => {
        if (!await sessions.allowLogin(digest(ip))) throw new AppError(429, 'LOGIN_RATE_LIMIT', 'Thử đăng nhập quá nhiều lần, vui lòng thử lại sau.');
      });
      const user = await users.findCredentialsByIdentifier(identifier);
      // Vẫn chạy scrypt khi tài khoản không tồn tại để giảm chênh lệch thời gian phản hồi.
      dummyHash ??= hashPassword(randomBytes(24).toString('hex'));
      const valid = await verifyPassword(password, user?.password_hash ?? await dummyHash);
      if (!user || !valid || user.account_status !== 'ACTIVE') {
        logger.warn('session.login_rejected', { userId: user?.user_id, reason: !user || !valid ? 'invalid_credentials' : 'account_inactive' });
        throw unauthorized();
      }
      const pair = tokens();
      const familyId = randomBytes(32).toString('hex');
      await sessionOperation(() => sessions.create({ accessHash: digest(pair.accessToken), refreshHash: digest(pair.refreshToken),
        familyId, userId: user.user_id, accessSeconds, refreshSeconds }));
      logger.info('session.created', { userId: user.user_id, sessionRef: digest(familyId).slice(0, 16), expiresIn: refreshSeconds });
      return toSessionResult(pair, user, refreshSeconds, accessSeconds);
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
        await sessionOperation(() => sessions.revokeFamily(state.familyId, previousHash, 'account_inactive'));
        logger.warn('session.refresh_blocked', { userId: state.userId, reason: !user ? 'account_deleted' : 'account_inactive' });
        throw unauthorized();
      }
      const pair = tokens();
      const ttl = await sessionOperation(() => sessions.rotate({ previousHash, refreshHash: digest(pair.refreshToken),
        accessHash: digest(pair.accessToken), state, accessSeconds }));
      if (ttl <= 0) {
        logger.warn(ttl < 0 ? 'session.refresh_reuse' : 'session.refresh_rejected', { userId: state.userId,
          sessionRef: digest(state.familyId).slice(0, 16), reason: ttl < 0 ? 'family_revoked' : 'expired_or_revoked' });
        throw unauthorized();
      }
      logger.info('session.rotated', { userId: state.userId, sessionRef: digest(state.familyId).slice(0, 16) });
      return toSessionResult(pair, user, Math.floor(ttl / 1000), accessSeconds);
    },
    // Kiểm tra phiên/BL rồi đọc lại tài khoản từ DB để áp dụng role và trạng thái hiện tại.
    async authenticate(token) {
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw unauthorized();
      const userId = await sessionOperation(() => sessions.find(digest(token)));
      if (!userId) throw unauthorized();
      const user = await users.findAccountById(userId);
      if (!user || user.account_status !== 'ACTIVE') throw unauthorized();
      return toPublicAccount(user);
    },
    // Verify & Profile: Cấp thêm access_token mới tinh để FE lưu vào session khi vào trang mới
    async verifyAndRotateToken(token) {
      const user = await this.authenticate(token);
      const newAccessToken = randomBytes(32).toString('hex');
      await sessionOperation(() => sessions.rotateAccessToken({
        oldAccessHash: digest(token),
        newAccessHash: digest(newAccessToken),
        accessSeconds,
      }));
      let profile = null;
      if (typeof users.findProfileByUserId === 'function') {
        profile = await users.findProfileByUserId(user.user_id);
      } else if (typeof users.findOwnProfileByUserId === 'function') {
        profile = await users.findOwnProfileByUserId(user.user_id);
      }
      const roleCode = user.role?.role_code || user.role;
      return {
        access_token: newAccessToken,
        accessToken: newAccessToken,
        token_type: 'Bearer',
        expires_in: accessSeconds,
        account: user,
        role: roleCode,
        role_code: roleCode,
        user_id: user.user_id,
        profile,
      };
    },
    // Chỉ đọc hồ sơ của user gắn với Bearer; không cung cấp API đọc tùy ý theo user_id.
    async profile(userId) {
      if (typeof users.findProfileByUserId === 'function') {
        return await users.findProfileByUserId(userId);
      }
      const data = await users.findOwnProfileByUserId(userId);
      if (!data) throw unauthorized();
      return data;
    },
    async getProfile(userId) {
      return this.profile(userId);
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
      logger.info('session.revoked', { userId: state.userId, sessionRef: digest(state.familyId).slice(0, 16), reason: 'logout' });
    },
    // Đổi generation và đưa các token thuộc phiên cũ của tài khoản vào BL.
    async logoutAll(userId) {
      await sessionOperation(() => sessions.revokeAll(userId));
      logger.info('session.all_revoked', { userId });
    },
  }, 'session');
}
