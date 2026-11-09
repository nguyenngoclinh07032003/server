import { logger } from '../shared/utils/logger.js';
import { createClient } from 'redis';
import { env } from './env.js';


// Không xếp hàng lệnh khi Redis mất kết nối; yêu cầu xác thực phải báo lỗi thay vì chờ ngầm.
export const redis = createClient({url:env.REDIS_URL,disableOfflineQueue:true,
  socket:{connectTimeout:3000,reconnectStrategy:false}});
// Chỉ lấy host/cổng/DB từ URL; không ghi username/password hay chuỗi URL gốc.
const address = new URL(env.REDIS_URL);
const connectionInfo = { host: address.hostname, port: Number(address.port || 6379),
  database: address.pathname.slice(1) || '0', tls: address.protocol === 'rediss:' };
const log = logger.child('Redis');
const target = `${connectionInfo.host}:${connectionInfo.port}/${connectionInfo.database}`;
redis.on('connect', () => log.debug(`Socket opened to ${target}`, connectionInfo));
redis.on('ready', () => log.info(`Ready at ${target}`, connectionInfo));
redis.on('end', () => log.info(`Disconnected from ${target}`));
redis.on('error', error => log.error(`Connection error at ${target}`, { err: error, ...connectionInfo }));
let connecting;


// Mở kết nối Redis khi cần. Các yêu cầu đồng thời dùng chung một Promise kết nối.
export async function connectRedis() {
  if(redis.isReady) return;
  if (!connecting) {
    log.info(`Connecting to ${target}`);
    connecting = redis.connect().finally(()=>{connecting=undefined;});
  }
  await connecting;
}
