import { randomBytes } from 'node:crypto';
import { redis, connectRedis } from '../../config/redis.js';

// Khóa phân tán cho mỗi lượt scheduler: khi chạy nhiều bản backend, chỉ bản giữ khóa mới chạy lượt đó.
// SET NX PX: chỉ ghi khi chưa có khóa, tự hết hạn sau ttlMs (bản giữ khóa chết giữa chừng thì khóa tự nhả).
// Giá trị khóa là token ngẫu nhiên; nhả khóa bằng Lua so sánh token rồi mới DEL để không xóa khóa của bản khác
// (trường hợp lượt chạy lâu hơn ttlMs và khóa đã được bản khác giành lại).
const releaseLua = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
  return 0`;
// Giữ khóa thêm ARGV[2] ms (chỉ khi vẫn đúng token): chạy xong một lượt thì giữ gần hết chu kỳ để bản khác
// tới nhịp của nó thấy khóa còn và bỏ qua, nên mỗi chu kỳ chỉ một bản chạy (không chỉ chặn chạy chồng).
const holdLua = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
  return 0`;

// client/connect mặc định là Redis thật; test truyền bản giả. namespace dùng để tách dữ liệu khi kiểm thử.
export function createSchedulerLock({ client = redis, connect = connectRedis, namespace = '',
  key = 'hrmss:scheduler:lock' } = {}) {
  const lockKey = namespace + key;
  return {
    // Giành khóa; trả token nếu giành được, null nếu bản khác đang giữ.
    async acquire(ttlMs) {
      await connect();
      const token = randomBytes(16).toString('hex');
      const result = await client.set(lockKey, token, { NX: true, PX: Math.max(1000, Math.floor(ttlMs)) });
      return result === 'OK' ? token : null;
    },
    // Nhả khóa nếu vẫn đúng token của mình; trả true khi đã xóa.
    async release(token) {
      await connect();
      return Number(await client.eval(releaseLua, { keys: [lockKey], arguments: [String(token)] })) === 1;
    },
    // Đổi thời hạn còn lại của khóa thành ms (vẫn đúng token mới đổi); trả true khi đã đổi.
    async hold(token, ms) {
      await connect();
      return Number(await client.eval(holdLua, { keys: [lockKey],
        arguments: [String(token), String(Math.max(1000, Math.floor(ms)))] })) === 1;
    },
  };
}
