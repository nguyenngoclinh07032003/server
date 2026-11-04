import { logger, errorFields } from '../shared/utils/logger.js';
import { createClient } from 'redis';
import { env } from './env.js';


// Không xếp hàng lệnh khi Redis mất kết nối; yêu cầu xác thực phải báo lỗi thay vì chờ ngầm.
export const redis = createClient({url:env.REDIS_URL,disableOfflineQueue:true,
  socket:{connectTimeout:3000,reconnectStrategy:false}});
// Chỉ lấy host/cổng/DB từ URL; không ghi username/password hay chuỗi URL gốc.
const address = new URL(env.REDIS_URL);
const connectionInfo = { host: address.hostname, port: Number(address.port || 6379),
  database: address.pathname.slice(1) || '0', tls: address.protocol === 'rediss:' };
redis.on('connect', () => logger.info('redis.connected', connectionInfo));
redis.on('ready', () => logger.info('redis.ready', connectionInfo));
redis.on('end', () => logger.info('redis.disconnected', connectionInfo));
redis.on('error', error => logger.error('redis.connection_error', { ...connectionInfo, ...errorFields(error) }));
let connecting;


// Mở kết nối Redis khi cần. Các yêu cầu đồng thời dùng chung một Promise kết nối.
export async function connectRedis() {
  if(redis.isReady) return;
  if (!connecting) {
    logger.info('redis.connecting', connectionInfo);
    connecting = redis.connect().finally(()=>{connecting=undefined;});
  }
  await connecting;
}
