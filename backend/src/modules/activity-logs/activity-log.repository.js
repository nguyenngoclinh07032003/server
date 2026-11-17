import { QueryTypes } from 'sequelize';
import { redis, connectRedis } from '../../config/redis.js';
import { ormContext } from '../../db/orm-context.js';

// Danh sách Redis chứa nhật ký thao tác, mới nhất ở đầu (LPUSH), cắt bớt theo maxEntries (LTRIM).
export const ACTIVITY_KEY = 'hrmss:activity:log';

const parse = (text) => {
  try { return JSON.parse(text); } catch { return null; }
};

export function createActivityLogRepository({ client = redis, connect = connectRedis, key = ACTIVITY_KEY, context } = {}) {
  return {
    // entries theo thứ tự thời gian (cũ -> mới): LPUSH nhiều giá trị đẩy lần lượt lên đầu nên dòng mới nhất nằm trên cùng.
    async append(entries, maxEntries) {
      await connect();
      await client.multi()
        .lPush(key, entries.map((e) => JSON.stringify(e)))
        .lTrim(key, 0, maxEntries - 1)
        .exec();
    },

    async range(start, stop) {
      await connect();
      return (await client.lRange(key, start, stop)).map(parse).filter(Boolean);
    },

    async count() {
      await connect();
      return client.lLen(key);
    },

    // Tên + role của người thao tác cho một trang nhật ký (chỉ các ID có trên trang, tối đa 100).
    async findUsers(userIds) {
      if (!userIds.length) return [];
      const { database, options } = ormContext(context);
      return database.query(`
        SELECT u.user_id, COALESCE(p.full_name, u.username) AS full_name, r.role_code
        FROM hrmss.user_account u
        JOIN hrmss.role r ON r.role_id = u.role_id
        LEFT JOIN hrmss.user_information p ON p.user_id = u.user_id
        WHERE u.user_id IN (:ids)`, { ...options, replacements: { ids: userIds }, type: QueryTypes.SELECT });
    },
  };
}
