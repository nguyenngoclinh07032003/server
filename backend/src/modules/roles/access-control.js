import { redis, connectRedis } from '../../config/redis.js';
import { logger } from '../../shared/utils/logger.js';
import { createRoleRepository } from './role.repository.js';

const log = logger.child('AccessControl');

/** Một giờ. Là lưới an toàn khi lỡ không xóa cache, không phải cơ chế chính. */
const CACHE_TTL_SECONDS = 3600;

/**
 * Quyền của từng ROLE, cache trên Redis.
 *
 * Quyền KHÔNG nằm trong JWT, cố ý: nằm trong token thì thu hồi quyền chỉ có hiệu lực khi
 * token hết hạn - 15 phút một nhân viên đã bị gỡ quyền vẫn thao tác được. Đọc quyền mỗi
 * request thì thu hồi có hiệu lực ngay ở request kế tiếp.
 *
 * Khác VietHaShop (cache theo user, vì một user nhiều role): HRMSS mỗi user đúng MỘT role,
 * nên cache theo role_code. Sửa ma trận của một role chỉ phải xóa MỘT key, không phải lần
 * lượt xóa cache của từng người đang giữ role đó.
 *
 * Redis lỗi khi ĐỌC thì rơi về đọc thẳng PostgreSQL (DB là nguồn sự thật, đọc DB không bao
 * giờ cấp thừa quyền). Redis lỗi khi XÓA thì ném lỗi: service gọi invalidate trong
 * transaction để thay đổi quyền rollback, không để DB đã gỡ quyền mà cache vẫn còn cấp.
 */
export function createAccessControl({
  client = redis,
  connect = connectRedis,
  repository = createRoleRepository,
  namespace = '',
  ttlSeconds = CACHE_TTL_SECONDS,
} = {}) {
  const cacheKey = (roleCode) => `${namespace}rbac:role:${roleCode}:permissions`;

  // Đọc chuỗi cache thành mảng mã quyền; sai định dạng thì trả null để dựng lại từ DB.
  function parse(raw) {
    try {
      const value = JSON.parse(raw);
      return Array.isArray(value) && value.every((code) => typeof code === 'string') ? value : null;
    } catch {
      return null;
    }
  }

  // Đọc mã quyền của role thẳng từ DB (không dùng transaction hiện tại).
  async function load(roleCode) {
    return repository().findPermissionCodesByRoleCode(roleCode);
  }

  return {
    /** Mã quyền của một role. Đọc cache, cache trượt thì dựng lại từ DB. */
    // Lưu ý: không có roleCode thì trả []; Redis lỗi (đọc hoặc ghi cache) thì đọc lại DB, không ném 503.
    async forRole(roleCode) {
      if (!roleCode) return [];
      try {
        await connect();
        const cached = await client.get(cacheKey(roleCode));
        if (cached !== null) {
          const parsed = parse(cached);
          if (parsed) {
            log.cache('HIT', cacheKey(roleCode));
            return parsed;
          }
          // Cache hỏng (đổi định dạng, ghi dở): dựng lại thay vì khóa người dùng khỏi hệ thống.
          log.warn(`Discarding unreadable permission cache for role ${roleCode}`);
        }
        log.cache('MISS', cacheKey(roleCode));
        const codes = await load(roleCode);
        await client.set(cacheKey(roleCode), JSON.stringify(codes), { EX: ttlSeconds });
        return codes;
      } catch (error) {
        log.warn(`Permission cache unavailable for role ${roleCode}, reading PostgreSQL`, error);
        return load(roleCode);
      }
    },

    /** Gọi sau mọi thay đổi ma trận quyền / xóa role. Xóa thay vì ghi đè để không đua ghi. */
    // Lưu ý: Redis lỗi thì ném lỗi để transaction của caller rollback.
    async invalidateRole(roleCode) {
      await connect();
      await client.del(cacheKey(roleCode));
      log.cache('DELETE', cacheKey(roleCode));
    },
  };
}

export const accessControl = createAccessControl();
