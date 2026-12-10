import { redis, connectRedis } from '../../config/redis.js';
import { randomBytes } from 'node:crypto';


// Các hàm bên dưới tạo khóa Redis; token chỉ xuất hiện dưới dạng SHA-256.
// family là nhóm phiên của một lần login; generation là phiên bản thu hồi chung của một user.
// prefix: mọi khóa Redis của phần đăng nhập đều bắt đầu bằng "hrmss:auth:" để gom nhóm và dễ quét.
const prefix = 'hrmss:auth:';
// accessKey: khóa lưu trạng thái của một access token, đặt tên theo bản băm SHA-256 của token.
const accessKey = hash => prefix + hash;
// familyKey: khóa của một nhóm phiên (một lần đăng nhập), lưu refresh token hiện hành, userId, generation.
const familyKey = id => prefix + 'family:' + id;
// refreshKey: khóa lưu trạng thái của một refresh token (theo bản băm).
const refreshKey = hash => prefix + 'refresh:' + hash;
// refreshGraceKey: đánh dấu refresh token vừa bị xoay; còn khóa này (TTL = thời gian ân hạn) thì gửi lại không bị coi là đánh cắp.
const refreshGraceKey = hash => prefix + 'refresh-grace:' + hash;
// generationKey: khóa lưu "phiên bản thu hồi" của một user; đổi giá trị này là mọi phiên cũ mất hiệu lực.
const generationKey = id => prefix + 'generation:' + id;
// blacklistKey: khóa đánh dấu đã thu hồi; type = 'access' | 'refresh' | 'family', id = bản băm hoặc familyId.
const blacklistKey = (type, id) => prefix + 'blacklist:' + type + ':' + id;
// Bộ đếm login sai: theo IP (giữ tên khóa cũ 'attempt:'), theo cặp (identifier đã băm + IP đã băm)
// và tổng theo identifier đã băm (mọi IP).
const loginAttemptKey = ipHash => prefix + 'attempt:' + ipHash;
const loginPairKey = (idHash, ipHash) => prefix + 'login-pair:' + idHash + ':' + ipHash;
const loginIdentifierKey = idHash => prefix + 'login-identifier:' + idHash;
// Giới hạn login sai (chỉ lần sai mới bị đếm):
// - ip: 20 lần / IP / 15 phút (một nguồn thử nhiều tài khoản);
// - identifierIp: 10 lần / (tài khoản + IP) / 15 phút — một nguồn chỉ tự chặn mình với tài khoản đó,
//   không khóa được chủ tài khoản đang đăng nhập từ IP khác;
// - identifier: 100 lần / tài khoản / 1 giờ trên mọi IP — trần chống dò mật khẩu phân tán, muốn chạm phải dùng
//   ít nhất 10 IP (mỗi IP tối đa 10 lần / 15 phút), nên một nguồn đơn lẻ không khóa được người dùng.
export const LOGIN_LIMITS = Object.freeze({
  ip: 20, identifierIp: 10, identifier: 100, windowSeconds: 900, identifierWindowSeconds: 3600,
});


// BL (blacklist) ghi token/nhóm bị thu hồi; TTL là thời gian hiệu lực còn lại.
// PTTL đọc TTL theo mili giây, PX đặt TTL; NX chỉ ghi khi chưa có để không gia hạn BL.
// blacklistLua: đoạn mã Lua dùng chung, được ghép vào đầu các script khác bằng ${blacklistLua},
// định nghĩa 2 hàm: blacklist(khóa nguồn, khóa BL, lý do) và revokeFamily(khóa nhóm, khóa BL nhóm, lý do).
const blacklistLua = `
  -- Ghi BL khi nguồn còn hạn; nguồn đã hết hạn hoặc không tồn tại thì bỏ qua.
  local function blacklist(source, blocked, reason)
    local ttl = redis.call('PTTL', source)
    if ttl > 0 then redis.call('SET', blocked, reason, 'PX', ttl, 'NX') end
  end
  -- Đánh dấu thu hồi cả nhóm rồi xóa dữ liệu nhóm đang hoạt động.
  local function revokeFamily(family, blocked, reason)
    blacklist(family, blocked, reason)
    redis.call('DEL', family)
  end
`;


// Quản lý phiên và BL trong Redis; giữ hash refresh đã dùng đến hết hạn để phát hiện dùng lại.
// client/connect mặc định là Redis thật; namespace mặc định rỗng (test truyền tiền tố riêng).
export function createSessionRepository({ client = redis, connect = connectRedis, namespace = '' } = {}) {
  
  // Thêm vùng tên riêng khi kiểm thử để dữ liệu test không chạm vào phiên thật.
  const key = value => namespace + value;
  
  // Chạy Lua nguyên tử trên Redis: các lệnh trong script không bị yêu cầu khác chen ngang.
  // KEYS chứa các khóa, ARGV chứa giá trị; mọi đối số được chuyển thành chuỗi.
  async function evaluate(script, keys, args = []) {
    await connect();
    return client.eval(script, { keys: keys.map(key), arguments: args.map(String) });
  }
  // Đếm số lần thử trong cửa sổ cố định; INCR và EXPIRE chạy nguyên tử.
  // Chỉ đặt thời hạn khi đếm lần đầu, nên các lần sau không kéo dài cửa sổ giới hạn.
  async function allowAttempt(attemptKey, limit, seconds) {
    const count = await evaluate(`local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return n`,
      [attemptKey], [seconds]);
    return count <= limit;
  }
  return {
    // Tạo nhóm phiên và cặp token cùng lúc; chỉ khởi tạo generation nếu user chưa có.
    // Nhóm/refresh sống 7 ngày từ login, access token sống 15 phút theo TTL service truyền vào.
    async create({ accessHash, refreshHash, familyId, userId, accessSeconds, refreshSeconds }) {
      await evaluate(`
        redis.call('SET', KEYS[4], ARGV[6], 'NX')
        local generation = redis.call('GET', KEYS[4])
        local state = cjson.encode({userId=ARGV[1], familyId=ARGV[2], generation=generation})
        redis.call('HSET', KEYS[2], 'current', ARGV[3], 'userId', ARGV[1], 'generation', generation)
        redis.call('EXPIRE', KEYS[2], ARGV[5])
        redis.call('SET', KEYS[3], state, 'EX', ARGV[5])
        redis.call('SET', KEYS[1], state, 'EX', ARGV[4])
        return 1`, [accessKey(accessHash), familyKey(familyId), refreshKey(refreshHash), generationKey(userId)],
      [userId, familyId, refreshHash, accessSeconds, refreshSeconds, randomBytes(32).toString('hex')]);
    },

    // Tìm access token, kiểm tra BL và nhóm phiên trước khi trả user_id.
    // Nếu nhóm/generation đã bị thu hồi, ghi BL của token theo TTL còn lại rồi từ chối.
    async find(hash) {
      const value = await evaluate(`
        if redis.call('EXISTS', KEYS[2]) == 1 then return false end
        return redis.call('GET', KEYS[1])`, [accessKey(hash), blacklistKey('access', hash)]);
      // Giá trị không phải JSON là phiên opaque kiểu cũ (trước JWT): không còn chấp nhận.
      if (!value?.startsWith('{')) return null;
      const state = JSON.parse(value);
      const valid = await evaluate(`${blacklistLua}
        if redis.call('EXISTS', KEYS[3]) == 1 then return 0 end
        if redis.call('EXISTS', KEYS[4]) == 1 or redis.call('EXISTS', KEYS[1]) == 0
          or (redis.call('GET', KEYS[2]) or '') ~= ARGV[1] then
          blacklist(KEYS[5], KEYS[3], 'revoked'); return 0
        end
        return 1`,
      [familyKey(state.familyId), generationKey(state.userId), blacklistKey('access', hash),
        blacklistKey('family', state.familyId), accessKey(hash)], [state.generation]);
      return valid === 1 ? state.userId : null;
    },
    
    // Đọc trạng thái refresh token để service kiểm tra tài khoản và thực hiện rotation.
    async findRefresh(hash) {
      // Token có BL rotated vẫn đi tới rotate() để phát hiện dùng lại và thu hồi cả nhóm.
      const value = await evaluate(`
        local reason = redis.call('GET', KEYS[2])
        if reason and reason ~= 'rotated' then return false end
        return redis.call('GET', KEYS[1])`, [refreshKey(hash), blacklistKey('refresh', hash)]);
      return value ? JSON.parse(value) : null;
    },
    
    // Đổi cặp token nguyên tử: đưa refresh cũ vào BL rồi lưu token mới với TTL còn lại.
    // Thời gian ân hạn (graceSeconds): refresh vừa xoay chưa quá graceSeconds mà được gửi lại (2 tab refresh cùng lúc,
    // app mất response do mạng yếu) thì cấp thêm một cặp token cùng nhóm thay vì coi là bị đánh cắp.
    // Token cấp trong ân hạn được ghi là token phụ hợp lệ (field 'alt:<hash>' của nhóm) để tab nào giữ cookie
    // cuối cùng cũng refresh tiếp được. Quá ân hạn mà dùng lại thì thu hồi cả nhóm như trước.
    // Trả về TTL (ms) còn lại của nhóm; 0 = nhóm hết hạn/bị thu hồi; -1 = dùng lại sau ân hạn (đã thu hồi nhóm).
    async rotate({ previousHash, refreshHash, accessHash, state, accessSeconds, graceSeconds = 0 }) {
      return evaluate(`${blacklistLua}
        -- Nhóm hết hạn, có BL hoặc sai generation thì không được cấp token mới.
        local ttl = redis.call('PTTL', KEYS[1])
        if ttl <= 0 or redis.call('EXISTS', KEYS[7]) == 1
          or (redis.call('GET', KEYS[2]) or '') ~= ARGV[1] then
          blacklist(KEYS[5], KEYS[6], 'revoked'); return 0
        end
        local altPrevious = 'alt:' .. ARGV[2]
        local isCurrent = redis.call('HGET', KEYS[1], 'current') == ARGV[2]
        local isAlt = redis.call('HEXISTS', KEYS[1], altPrevious) == 1
        if redis.call('EXISTS', KEYS[6]) == 1 or not (isCurrent or isAlt) then
          -- Refresh vừa xoay trong ân hạn: cấp cặp mới cùng nhóm, không đổi current và không thu hồi.
          if redis.call('EXISTS', KEYS[8]) == 1 then
            redis.call('HSET', KEYS[1], 'alt:' .. ARGV[3], '1')
            redis.call('SET', KEYS[3], ARGV[4], 'PX', ttl)
            redis.call('SET', KEYS[4], ARGV[4], 'PX', math.min(ttl, tonumber(ARGV[5])*1000))
            return ttl
          end
          -- Quá ân hạn: coi là bị đánh cắp, thu hồi nhóm (kể cả access token vừa được cấp trước đó).
          revokeFamily(KEYS[1], KEYS[7], 'refresh_reuse'); return -1
        end
        -- Giữ mốc hết hạn tuyệt đối của nhóm; không kéo dài thêm 7 ngày khi rotation.
        blacklist(KEYS[5], KEYS[6], 'rotated')
        -- Đánh dấu thời điểm xoay: khóa ân hạn tự hết sau graceSeconds.
        local graceMs = math.min(ttl, tonumber(ARGV[6]) * 1000)
        if graceMs > 0 then redis.call('SET', KEYS[8], '1', 'PX', graceMs) end
        if isCurrent then
          redis.call('HSET', KEYS[1], 'current', ARGV[3])
        else
          redis.call('HDEL', KEYS[1], altPrevious)
          redis.call('HSET', KEYS[1], 'alt:' .. ARGV[3], '1')
        end
        redis.call('SET', KEYS[3], ARGV[4], 'PX', ttl)
        redis.call('SET', KEYS[4], ARGV[4], 'PX', math.min(ttl, tonumber(ARGV[5])*1000))
        return ttl`, [familyKey(state.familyId), generationKey(state.userId), refreshKey(refreshHash), accessKey(accessHash),
        refreshKey(previousHash), blacklistKey('refresh', previousHash), blacklistKey('family', state.familyId),
        refreshGraceKey(previousHash)],
      [state.generation, previousHash, refreshHash, JSON.stringify(state), accessSeconds,
        Math.max(0, Math.floor(Number(graceSeconds) || 0))]);
    },

    // Ghi BL nhóm và refresh token được chỉ định, rồi xóa nhóm phiên đang hoạt động.
    async revokeFamily(familyId, refreshHash, reason = 'revoked') {
      await evaluate(`${blacklistLua}
        revokeFamily(KEYS[1], KEYS[2], ARGV[1])
        if ARGV[2] ~= '' then blacklist(KEYS[3], KEYS[4], ARGV[1]) end
        return 1`, [familyKey(familyId), blacklistKey('family', familyId), refreshKey(refreshHash ?? ''),
        blacklistKey('refresh', refreshHash ?? '')], [reason, refreshHash ?? '']);
    },

    // Logout bằng access token: ghi BL token, thu hồi nhóm nếu có và xóa khóa access.
    async remove(hash) {
      await evaluate(`${blacklistLua}
        local value = redis.call('GET', KEYS[1])
        blacklist(KEYS[1], KEYS[2], 'logout')
        if value and string.sub(value, 1, 1) == '{' then
          local state = cjson.decode(value)
          revokeFamily(ARGV[1] .. state.familyId, ARGV[2] .. state.familyId, 'logout')
        end
        redis.call('DEL', KEYS[1]); return 1`, [accessKey(hash), blacklistKey('access', hash)],
      [key(familyKey('')), key(blacklistKey('family', ''))]);
    },

    // Thu hồi các phiên của user; không ảnh hưởng user khác hoặc lần login sau mốc thu hồi.
    async revokeAll(userId) {
      await connect();
      const revokedFamilies = new Set();
      // Đổi generation nguyên tử để chặn ngay các nhóm cũ, kể cả khi đang refresh đồng thời.
      const previous = await evaluate(`
        local previous = redis.call('GET', KEYS[1]) or ''
        redis.call('SET', KEYS[1], ARGV[1]); return previous`,
      [generationKey(userId)], [randomBytes(32).toString('hex')]);
      // SCAN duyệt từng đợt để ghi BL từng token, tránh khóa Redis bằng một script quét toàn bộ.
      // Generation đã đổi nên các nhóm cũ bị chặn ngay trong lúc quét; chỉ xử lý generation cũ.
      for await (const candidate of client.scanIterator({ MATCH: key(prefix) + '*', COUNT: 100 })) {
        const match = candidate.slice(key(prefix).length).match(/^(refresh:)?([a-f0-9]{64})$/);
        if (!match) continue;
        const type = match[1] ? 'refresh' : 'access';
        const revoked = await client.eval(`${blacklistLua}
          local value = redis.call('GET', KEYS[1])
          if not value then return 0 end
          local sessionId = ARGV[6]
          if string.sub(value, 1, 1) == '{' then
            local state = cjson.decode(value)
            if state.userId ~= ARGV[1] or state.generation ~= ARGV[2] then return 0 end
            if redis.call('EXISTS', ARGV[3] .. state.familyId) == 1
              and redis.call('EXISTS', ARGV[4] .. state.familyId) == 0 then
              sessionId = state.familyId
            else sessionId = '' end
            revokeFamily(ARGV[3] .. state.familyId, ARGV[4] .. state.familyId, 'logout_all')
          elseif value ~= ARGV[1] then return 0 end
          blacklist(KEYS[1], KEYS[2], 'logout_all')
          if ARGV[5] == 'access' then redis.call('DEL', KEYS[1]) end
          return sessionId`, { keys: [candidate, key(blacklistKey(type, match[2]))],
          arguments: [String(userId), previous, key(familyKey('')), key(blacklistKey('family', '')), type, match[2]] });
        if (revoked) revokedFamilies.add(String(revoked));
      }
      return revokedFamilies.size;
    },

    // Kiểm tra VÀ giữ chỗ 1 lượt thử trong cùng 1 script nguyên tử cho 3 giới hạn của LOGIN_LIMITS: theo IP,
    // theo (tài khoản + IP) và tổng theo tài khoản. Còn lượt thì tăng cả 3 bộ đếm ngay (trước khi băm mật khẩu)
    // để nhiều request gửi song song không cùng lọt qua bước kiểm tra (check-then-act); hết lượt thì không tăng.
    // Mỗi bộ đếm có cửa sổ cố định riêng (15 phút cho IP và cặp tài khoản + IP, 1 giờ cho tổng theo tài khoản)
    // tính từ lượt đầu, không gia hạn. Login đúng mật khẩu thì service gọi releaseLoginAttempt để trả lại lượt,
    // nên chỉ lần sai mới còn bị tính (tài khoản không tồn tại cũng bị tính như thường, không lộ tài khoản có thật).
    async allowLogin(ipHash, identifierHash) {
      const idHash = identifierHash ?? '';
      return Number(await evaluate(`
        for i = 1, #KEYS do
          if tonumber(redis.call('GET', KEYS[i]) or '0') >= tonumber(ARGV[i]) then return 0 end
        end
        for i = 1, #KEYS do
          if redis.call('INCR', KEYS[i]) == 1 then redis.call('EXPIRE', KEYS[i], ARGV[#KEYS + i]) end
        end
        return 1`, [loginAttemptKey(ipHash), loginPairKey(idHash, ipHash), loginIdentifierKey(idHash)],
      [LOGIN_LIMITS.ip, LOGIN_LIMITS.identifierIp, LOGIN_LIMITS.identifier,
        LOGIN_LIMITS.windowSeconds, LOGIN_LIMITS.windowSeconds, LOGIN_LIMITS.identifierWindowSeconds])) === 1;
    },

    // Trả lại lượt đã giữ bởi allowLogin khi mật khẩu đúng (kể cả tài khoản bị khóa / ngừng hoạt động):
    // giảm cả 3 bộ đếm, không xuống dưới 0, giữ nguyên thời hạn; bộ đếm về 0 thì xóa.
    async releaseLoginAttempt(ipHash, identifierHash) {
      const idHash = identifierHash ?? '';
      await evaluate(`
        for i = 1, #KEYS do
          local current = tonumber(redis.call('GET', KEYS[i]) or '0')
          if current <= 1 then redis.call('DEL', KEYS[i]) else redis.call('DECR', KEYS[i]) end
        end
        return 1`, [loginAttemptKey(ipHash), loginPairKey(idHash, ipHash), loginIdentifierKey(idHash)], []);
    },

    // Đặt lại mật khẩu thành công (đã chứng minh là chủ tài khoản bằng mã OTP): xóa bộ đếm login sai theo tài khoản
    // (từng identifier) và theo cặp tài khoản + IP này để đăng nhập lại ngay bằng mật khẩu mới.
    // Bộ đếm theo IP giữ nguyên (chặn một nguồn thử nhiều tài khoản).
    async clearLoginAttempts(identifierHashes, ipHash) {
      const keys = identifierHashes.flatMap((idHash) => [loginPairKey(idHash, ipHash), loginIdentifierKey(idHash)]);
      if (keys.length) await evaluate(`return redis.call('DEL', unpack(KEYS))`, keys, []);
    },

    // Giới hạn 10 lần đăng ký/IP trong 1 giờ; mỗi lần đăng ký tốn scrypt (CPU/RAM).
    allowSignup(hash) {
      return allowAttempt(prefix + 'signup-attempt:' + hash, 10, 3600);
    },

    // Thao tác nhạy cảm của người đã đăng nhập, đếm theo tài khoản (key chỉ gồm tên thao tác + user_id).
    allowUserAction(action, userId, limit, windowSeconds) {
      return allowAttempt(prefix + 'user-action:' + action + ':' + userId, limit, windowSeconds);
    },

    // Quên mật khẩu: 5 lần yêu cầu mã/IP và 3 lần/tài khoản trong 15 phút để chặn spam email.
    allowPasswordResetRequest(ipHash) {
      return allowAttempt(prefix + 'reset-request-ip:' + ipHash, 5, 900);
    },
    // Giới hạn theo tài khoản (3 lần/15 phút), đi kèm giới hạn theo IP ở trên.
    allowPasswordResetForUser(userId) {
      return allowAttempt(prefix + 'reset-request-user:' + userId, 3, 900);
    },
    // Giới hạn 20 lần gửi mã đặt lại/IP trong 15 phút (mỗi lần đúng mã tốn scrypt).
    allowPasswordResetVerify(ipHash) {
      return allowAttempt(prefix + 'reset-verify-ip:' + ipHash, 20, 900);
    },

    // Lưu hash mã đặt lại mật khẩu (không lưu mã thô); mã mới ghi đè mã cũ và đặt lại số lần thử.
    async savePasswordReset(userId, codeHash, seconds) {
      await connect();
      await client.set(key(prefix + 'password-reset:' + userId),
        JSON.stringify({ hash: codeHash, attempts: 0 }), { EX: seconds });
    },

    // Kiểm tra mã nguyên tử: đúng thì xóa (dùng một lần) và trả 1; sai thì tăng số lần thử và trả 0;
    // sai đến lần thứ maxAttempts thì xóa mã và trả -1; không có/hết hạn trả 0.
    async consumePasswordReset(userId, codeHash, maxAttempts) {
      return Number(await evaluate(`
        local value = redis.call('GET', KEYS[1])
        if not value then return 0 end
        local state = cjson.decode(value)
        if state.hash == ARGV[1] then redis.call('DEL', KEYS[1]); return 1 end
        state.attempts = state.attempts + 1
        if state.attempts >= tonumber(ARGV[2]) then redis.call('DEL', KEYS[1]); return -1 end
        redis.call('SET', KEYS[1], cjson.encode(state), 'KEEPTTL')
        return 0`, [prefix + 'password-reset:' + userId], [codeHash, maxAttempts]));
    },
  };
}
