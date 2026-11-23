// redis: kết nối Redis dùng chung (nơi lưu phiên đăng nhập); connectRedis: mở kết nối khi cần.
import { redis, connectRedis } from '../../config/redis.js';
// randomBytes: sinh chuỗi ngẫu nhiên an toàn (dùng làm mã "generation" của tài khoản).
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
// generationKey: khóa lưu "phiên bản thu hồi" của một user; đổi giá trị này là mọi phiên cũ mất hiệu lực.
const generationKey = id => prefix + 'generation:' + id;
// blacklistKey: khóa đánh dấu đã thu hồi; type = 'access' | 'refresh' | 'family', id = bản băm hoặc familyId.
const blacklistKey = (type, id) => prefix + 'blacklist:' + type + ':' + id;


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
  // key(value): gắn namespace vào trước tên khóa Redis.
  const key = value => namespace + value;
  
  // Chạy Lua nguyên tử trên Redis: các lệnh trong script không bị yêu cầu khác chen ngang.
  // KEYS chứa các khóa, ARGV chứa giá trị; mọi đối số được chuyển thành chuỗi.
  async function evaluate(script, keys, args = []) {
    // Bảo đảm đã kết nối Redis trước khi gửi lệnh.
    await connect();
    // Gửi script cho Redis chạy; mỗi khóa được gắn namespace, mỗi giá trị đổi sang chuỗi.
    return client.eval(script, { keys: keys.map(key), arguments: args.map(String) });
  }
  // Đếm số lần thử trong cửa sổ cố định; INCR và EXPIRE chạy nguyên tử.
  // Chỉ đặt thời hạn khi đếm lần đầu, nên các lần sau không kéo dài cửa sổ giới hạn.
  // attemptKey: khóa bộ đếm; limit: số lần tối đa; seconds: độ dài cửa sổ tính bằng giây.
  async function allowAttempt(attemptKey, limit, seconds) {
    // Script Lua: tăng bộ đếm thêm 1 (INCR); nếu là lần đầu (n == 1) thì đặt hạn tự xóa; trả số lần hiện tại.
    // count: số lần đã thử trong cửa sổ hiện tại (tính cả lần này).
    const count = await evaluate(`local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return n`,
      // KEYS[1] = khóa bộ đếm; ARGV[1] = số giây của cửa sổ.
      [attemptKey], [seconds]);
    // true = còn trong giới hạn (cho phép); false = vượt giới hạn (service sẽ trả 429).
    return count <= limit;
  }
  // Trả object gồm các hàm thao tác Redis; session.service.js gọi các hàm này.
  return {
    // Tạo nhóm phiên và cặp token cùng lúc; chỉ khởi tạo generation nếu user chưa có.
    // Nhóm/refresh sống 7 ngày từ login, access token sống 15 phút theo TTL service truyền vào.
    // Script Lua (chạy liền một mạch, không bị chen ngang):
    //   1) tạo generation cho user nếu chưa có (SET ... NX), rồi đọc generation hiện tại;
    //   2) state = JSON { userId, familyId, generation } - thông tin chung của access và refresh token;
    //   3) ghi khóa nhóm (current = hash refresh hiện hành, userId, generation), hạn 7 ngày;
    //   4) ghi khóa refresh (hạn 7 ngày) và khóa access (hạn 15 phút), cả hai cùng giá trị state.
    async create({ accessHash, refreshHash, familyId, userId, accessSeconds, refreshSeconds }) {
      // KEYS: [1] khóa access, [2] khóa nhóm, [3] khóa refresh, [4] khóa generation (xem mảng sau script).
      await evaluate(`
        redis.call('SET', KEYS[4], ARGV[6], 'NX')
        local generation = redis.call('GET', KEYS[4])
        local state = cjson.encode({userId=ARGV[1], familyId=ARGV[2], generation=generation})
        redis.call('HSET', KEYS[2], 'current', ARGV[3], 'userId', ARGV[1], 'generation', generation)
        redis.call('EXPIRE', KEYS[2], ARGV[5])
        redis.call('SET', KEYS[3], state, 'EX', ARGV[5])
        redis.call('SET', KEYS[1], state, 'EX', ARGV[4])
        return 1`, [accessKey(accessHash), familyKey(familyId), refreshKey(refreshHash), generationKey(userId)],
      // ARGV: [1] userId, [2] familyId, [3] hash refresh, [4] giây sống access, [5] giây sống nhóm/refresh,
      // [6] chuỗi ngẫu nhiên làm generation mới (chỉ dùng khi user chưa có generation).
      [userId, familyId, refreshHash, accessSeconds, refreshSeconds, randomBytes(32).toString('hex')]);
    },

    // Tìm access token, kiểm tra BL và nhóm phiên trước khi trả user_id.
    // Nếu nhóm/generation đã bị thu hồi, ghi BL của token theo TTL còn lại rồi từ chối.
    // hash: bản băm SHA-256 của access token app gửi lên (không bao giờ dùng token thô làm khóa).
    async find(hash) {
      // Bước 1 - script Lua: token đã nằm trong BL thì trả "không có"; ngược lại đọc state của access token.
      // value: chuỗi JSON state, hoặc null nếu token không tồn tại / hết hạn / đã bị thu hồi.
      const value = await evaluate(`
        if redis.call('EXISTS', KEYS[2]) == 1 then return false end
        return redis.call('GET', KEYS[1])`, [accessKey(hash), blacklistKey('access', hash)]);
      // Giá trị không phải JSON là phiên opaque kiểu cũ (trước JWT): không còn chấp nhận.
      // Trả null (không có hoặc không phải JSON) -> service báo 401.
      if (!value?.startsWith('{')) return null;
      // state = { userId, familyId, generation } của access token.
      const state = JSON.parse(value);
      // Bước 2 - script Lua kiểm tra phiên còn hợp lệ:
      //   - token đã bị BL -> 0;
      //   - nhóm bị BL, nhóm không còn, hoặc generation của user đã đổi (vd. logout-all)
      //     -> ghi BL cho token này (lý do 'revoked') rồi trả 0;
      //   - còn lại -> 1 (hợp lệ).
      // valid: 1 = hợp lệ, 0 = bị từ chối.
      const valid = await evaluate(`${blacklistLua}
        if redis.call('EXISTS', KEYS[3]) == 1 then return 0 end
        if redis.call('EXISTS', KEYS[4]) == 1 or redis.call('EXISTS', KEYS[1]) == 0
          or (redis.call('GET', KEYS[2]) or '') ~= ARGV[1] then
          blacklist(KEYS[5], KEYS[3], 'revoked'); return 0
        end
        return 1`,
      // KEYS: [1] khóa nhóm, [2] khóa generation, [3] BL của access token,
      // [4] BL của nhóm, [5] khóa access token; ARGV[1] = generation ghi trong state.
      [familyKey(state.familyId), generationKey(state.userId), blacklistKey('access', hash),
        blacklistKey('family', state.familyId), accessKey(hash)], [state.generation]);
      // Hợp lệ thì trả user_id chủ token; không thì null.
      return valid === 1 ? state.userId : null;
    },
    
    // Đọc trạng thái refresh token để service kiểm tra tài khoản và thực hiện rotation.
    // hash: bản băm SHA-256 của refresh token.
    async findRefresh(hash) {
      // Token có BL rotated vẫn đi tới rotate() để phát hiện dùng lại và thu hồi cả nhóm.
      // Script Lua: token bị BL vì lý do khác 'rotated' (logout, revoked...) -> "không có";
      // còn lại trả state của refresh token. KEYS: [1] khóa refresh, [2] BL của refresh.
      // value: chuỗi JSON state hoặc null.
      const value = await evaluate(`
        local reason = redis.call('GET', KEYS[2])
        if reason and reason ~= 'rotated' then return false end
        return redis.call('GET', KEYS[1])`, [refreshKey(hash), blacklistKey('refresh', hash)]);
      // Có giá trị thì đổi JSON thành object { userId, familyId, generation }; không có thì null.
      return value ? JSON.parse(value) : null;
    },
    
    // Đổi cặp token nguyên tử: đưa refresh cũ vào BL rồi lưu token mới với TTL còn lại.
    // Hai lần refresh đồng thời: lần sau thấy token đã dùng sẽ thu hồi cả nhóm.
    // previousHash: hash refresh cũ; refreshHash/accessHash: hash cặp token mới; state: thông tin nhóm.
    // Script Lua trả về:
    //   0  -> nhóm hết hạn / bị BL / generation đã đổi: ghi BL refresh cũ ('revoked'), không cấp token;
    //   -1 -> refresh cũ đã dùng rồi (hoặc không phải token hiện hành của nhóm) = nghi bị đánh cắp:
    //         thu hồi cả nhóm ('refresh_reuse');
    //   >0 -> thành công: số mili giây nhóm còn sống; refresh cũ vào BL ('rotated'), nhóm trỏ sang
    //         refresh mới, lưu refresh mới (hạn = phần còn lại của nhóm) và access mới (tối đa 15 phút).
    async rotate({ previousHash, refreshHash, accessHash, state, accessSeconds }) {
      // Trả thẳng kết quả script (0, -1 hoặc số mili giây còn lại) cho service xử lý.
      return evaluate(`${blacklistLua}
        -- Nhóm hết hạn, có BL hoặc sai generation thì không được cấp token mới.
        local ttl = redis.call('PTTL', KEYS[1])
        if ttl <= 0 or redis.call('EXISTS', KEYS[7]) == 1
          or (redis.call('GET', KEYS[2]) or '') ~= ARGV[1] then
          blacklist(KEYS[5], KEYS[6], 'revoked'); return 0
        end
        -- Refresh cũ đã dùng: thu hồi nhóm, bao gồm cả access token vừa được cấp trước đó.
        if redis.call('EXISTS', KEYS[6]) == 1 or redis.call('HGET', KEYS[1], 'current') ~= ARGV[2] then
          revokeFamily(KEYS[1], KEYS[7], 'refresh_reuse'); return -1
        end
        -- Giữ mốc hết hạn tuyệt đối của nhóm; không kéo dài thêm 7 ngày khi rotation.
        blacklist(KEYS[5], KEYS[6], 'rotated')
        redis.call('HSET', KEYS[1], 'current', ARGV[3])
        redis.call('SET', KEYS[3], ARGV[4], 'PX', ttl)
        redis.call('SET', KEYS[4], ARGV[4], 'PX', math.min(ttl, tonumber(ARGV[5])*1000))
        return ttl`, [familyKey(state.familyId), generationKey(state.userId), refreshKey(refreshHash), accessKey(accessHash),
        // KEYS: [1] nhóm, [2] generation, [3] refresh mới, [4] access mới,
        // [5] refresh cũ, [6] BL refresh cũ, [7] BL nhóm.
        refreshKey(previousHash), blacklistKey('refresh', previousHash), blacklistKey('family', state.familyId)],
      // ARGV: [1] generation trong state, [2] hash refresh cũ, [3] hash refresh mới,
      // [4] state dạng JSON (lưu cho token mới), [5] số giây sống của access token.
      [state.generation, previousHash, refreshHash, JSON.stringify(state), accessSeconds]);
    },

    // Ghi BL nhóm và refresh token được chỉ định, rồi xóa nhóm phiên đang hoạt động.
    // reason: lý do ghi vào BL (mặc định 'revoked'; service truyền 'logout', 'account_inactive'...).
    // Script Lua: gọi revokeFamily (ghi BL nhóm + xóa khóa nhóm); nếu có hash refresh thì ghi BL luôn
    // cho refresh token đó. KEYS: [1] nhóm, [2] BL nhóm, [3] refresh, [4] BL refresh;
    // ARGV: [1] lý do, [2] hash refresh (chuỗi rỗng nếu không có).
    async revokeFamily(familyId, refreshHash, reason = 'revoked') {
      await evaluate(`${blacklistLua}
        revokeFamily(KEYS[1], KEYS[2], ARGV[1])
        if ARGV[2] ~= '' then blacklist(KEYS[3], KEYS[4], ARGV[1]) end
        return 1`, [familyKey(familyId), blacklistKey('family', familyId), refreshKey(refreshHash ?? ''),
        blacklistKey('refresh', refreshHash ?? '')], [reason, refreshHash ?? '']);
    },

    // Logout bằng access token: ghi BL token, thu hồi nhóm nếu có và xóa khóa access.
    // Script Lua: đọc state của access token; ghi BL cho token ('logout'); nếu state là JSON
    // thì ghép tiền tố + familyId để thu hồi cả nhóm; cuối cùng xóa khóa access.
    // KEYS: [1] khóa access, [2] BL access; ARGV: [1] tiền tố khóa nhóm, [2] tiền tố BL nhóm
    // (truyền tiền tố vì familyId chỉ biết được bên trong script sau khi đọc state).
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
    // Dùng cho logout-all, đổi mật khẩu, đặt lại mật khẩu, tự xóa tài khoản. Trả số phiên đã thu hồi.
    async revokeAll(userId) {
      // Bảo đảm đã kết nối Redis (đoạn quét bên dưới gọi client trực tiếp).
      await connect();
      // revokedFamilies: tập các nhóm phiên đã thu hồi (Set tự bỏ trùng) để đếm số thiết bị bị đăng xuất.
      const revokedFamilies = new Set();
      // Đổi generation nguyên tử để chặn ngay các nhóm cũ, kể cả khi đang refresh đồng thời.
      // Script Lua: đọc generation cũ (chưa có thì ''), ghi generation mới ngẫu nhiên, trả generation cũ.
      // previous: generation cũ, dùng để nhận ra token nào thuộc các phiên trước mốc thu hồi.
      const previous = await evaluate(`
        local previous = redis.call('GET', KEYS[1]) or ''
        redis.call('SET', KEYS[1], ARGV[1]); return previous`,
      // KEYS[1] = khóa generation của user; ARGV[1] = generation mới (32 byte ngẫu nhiên dạng hex).
      [generationKey(userId)], [randomBytes(32).toString('hex')]);
      // SCAN duyệt từng đợt để ghi BL từng token, tránh khóa Redis bằng một script quét toàn bộ.
      // Generation đã đổi nên các nhóm cũ bị chặn ngay trong lúc quét; chỉ xử lý generation cũ.
      // candidate: tên một khóa Redis bắt đầu bằng tiền tố auth (mỗi đợt quét khoảng 100 khóa).
      for await (const candidate of client.scanIterator({ MATCH: key(prefix) + '*', COUNT: 100 })) {
        // Bỏ tiền tố rồi chỉ nhận 2 dạng: "<64 hex>" (access token) hoặc "refresh:<64 hex>" (refresh token).
        // match[1] = "refresh:" nếu là refresh; match[2] = bản băm của token.
        const match = candidate.slice(key(prefix).length).match(/^(refresh:)?([a-f0-9]{64})$/);
        // Khóa khác (nhóm, BL, generation, bộ đếm...) thì bỏ qua, xét khóa tiếp theo.
        if (!match) continue;
        // type: loại token của khóa này, dùng để chọn đúng khóa BL.
        const type = match[1] ? 'refresh' : 'access';
        // Script Lua cho từng token:
        //   - không còn giá trị -> 0 (bỏ qua);
        //   - state JSON nhưng của user khác hoặc generation khác generation cũ -> 0 (không đụng tới);
        //   - đúng phiên cũ của user: thu hồi nhóm ('logout_all'); trả familyId nếu nhóm còn hoạt động
        //     trước đó (để đếm), trả '' nếu nhóm đã bị thu hồi rồi;
        //   - giá trị kiểu cũ (không phải JSON) phải bằng userId mới xử lý;
        //   - sau đó ghi BL cho token và xóa khóa nếu là access token.
        // revoked: familyId (hoặc bản băm với dữ liệu kiểu cũ) nếu vừa thu hồi; 0 hoặc '' nếu không.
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
          // ARGV: [1] userId, [2] generation cũ, [3] tiền tố khóa nhóm, [4] tiền tố BL nhóm,
          // [5] loại token, [6] bản băm token. (Gọi client.eval trực tiếp nên khóa đã tự gắn namespace.)
          arguments: [String(userId), previous, key(familyKey('')), key(blacklistKey('family', '')), type, match[2]] });
        // Có thu hồi thật thì thêm vào tập (nhiều token cùng một nhóm chỉ đếm một lần).
        if (revoked) revokedFamilies.add(String(revoked));
      }
      // Số nhóm phiên (thiết bị) đã bị đăng xuất.
      return revokedFamilies.size;
    },

    // Giới hạn 20 lần login/IP trong 15 phút.
    // hash: bản băm SHA-256 của IP (không lưu IP thô); trả true = còn được thử.
    allowLogin(hash) {
      // Khóa bộ đếm "attempt:<hash IP>", tối đa 20 lần, cửa sổ 900 giây.
      return allowAttempt(prefix + 'attempt:' + hash, 20, 900);
    },

    // Giới hạn 10 lần đăng ký/IP trong 1 giờ; mỗi lần đăng ký tốn scrypt (CPU/RAM).
    allowSignup(hash) {
      // Khóa bộ đếm "signup-attempt:<hash IP>", tối đa 10 lần, cửa sổ 3600 giây.
      return allowAttempt(prefix + 'signup-attempt:' + hash, 10, 3600);
    },

    // Thao tác nhạy cảm của người đã đăng nhập, đếm theo tài khoản (key chỉ gồm tên thao tác + user_id).
    // limit / windowSeconds do service quyết định theo từng thao tác (bảng USER_ACTION_LIMITS).
    allowUserAction(action, userId, limit, windowSeconds) {
      // Khóa bộ đếm "user-action:<thao tác>:<user_id>".
      return allowAttempt(prefix + 'user-action:' + action + ':' + userId, limit, windowSeconds);
    },

    // Quên mật khẩu: 5 lần yêu cầu mã/IP và 3 lần/tài khoản trong 15 phút để chặn spam email.
    // Giới hạn theo IP: tối đa 5 lần xin mã / 15 phút.
    allowPasswordResetRequest(ipHash) {
      // Khóa bộ đếm "reset-request-ip:<hash IP>".
      return allowAttempt(prefix + 'reset-request-ip:' + ipHash, 5, 900);
    },
    // Giới hạn theo tài khoản: tối đa 3 lần xin mã / 15 phút.
    allowPasswordResetForUser(userId) {
      // Khóa bộ đếm "reset-request-user:<user_id>".
      return allowAttempt(prefix + 'reset-request-user:' + userId, 3, 900);
    },
    // Giới hạn 20 lần gửi mã đặt lại/IP trong 15 phút (mỗi lần đúng mã tốn scrypt).
    allowPasswordResetVerify(ipHash) {
      // Khóa bộ đếm "reset-verify-ip:<hash IP>".
      return allowAttempt(prefix + 'reset-verify-ip:' + ipHash, 20, 900);
    },

    // Lưu hash mã đặt lại mật khẩu (không lưu mã thô); mã mới ghi đè mã cũ và đặt lại số lần thử.
    // seconds: thời gian sống của mã (service truyền 600 giây = 10 phút).
    async savePasswordReset(userId, codeHash, seconds) {
      // Bảo đảm đã kết nối Redis (lệnh dưới gọi client trực tiếp, không qua evaluate).
      await connect();
      // Ghi khóa "password-reset:<user_id>" = JSON { hash, attempts: 0 }, tự xóa sau seconds giây (EX).
      await client.set(key(prefix + 'password-reset:' + userId),
        JSON.stringify({ hash: codeHash, attempts: 0 }), { EX: seconds });
    },

    // Kiểm tra mã nguyên tử: đúng thì xóa (dùng một lần) và trả 1; sai thì tăng số lần thử và trả 0;
    // sai đến lần thứ maxAttempts thì xóa mã và trả -1; không có/hết hạn trả 0.
    // Chạy bằng Lua để hai người thử cùng lúc không đếm sai số lần; khi sai, ghi lại giữ nguyên hạn cũ (KEEPTTL).
    async consumePasswordReset(userId, codeHash, maxAttempts) {
      // Number(...): bảo đảm kết quả là số (1, 0 hoặc -1). KEYS[1] = khóa mã; ARGV: [1] hash mã nhập, [2] số lần tối đa.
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
