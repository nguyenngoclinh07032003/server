import { logger } from '../shared/utils/logger.js';
import pg from 'pg';
import { env } from './env.js';
import { sequelize } from './sequelize.js';
import { redis, connectRedis } from './redis.js';

// Cột DATE giữ dạng chuỗi YYYY-MM-DD, tránh tự đổi theo múi giờ máy chạy.
// TIMESTAMP (1114) KHÔNG đặt lại ở đây: sequelize.js đã đọc theo UTC; ghi đè thành chuỗi làm
// Sequelize hiểu giờ theo múi giờ máy (máy +07 lệch 7 tiếng: trễ hẹn, chặn sửa/hủy đơn, tác vụ định kỳ).
pg.types.setTypeParser(1082, value => value);

// Dùng chung nhóm kết nối PostgreSQL; truy vấn mặc định trong schema hrmss, múi giờ UTC.
export const pool = new pg.Pool({host:env.DB_HOST,port:env.DB_PORT,user:env.DB_USER,
  password:env.DB_PASSWORD,database:env.DB_NAME,max:10,connectionTimeoutMillis:3000,
  query_timeout:3000,options:'-c timezone=UTC -c search_path=hrmss'});
const log = logger.child('Postgres');
pool.on('error', error => log.error('Idle client error in PostgreSQL pool', error));

// Kiểm tra PostgreSQL/Redis trước khi nhận request; đóng kết nối nếu khởi động thất bại.
export async function checkConnections() {
  try {
    log.info(`Connecting to ${env.DB_HOST}:${env.DB_PORT}/${env.DB_NAME}`, {
      host: env.DB_HOST, port: env.DB_PORT, database: env.DB_NAME, dbUser: env.DB_USER, schema: 'hrmss', poolMax: 10 });
    await sequelize.authenticate();
    log.info(`Connected to ${env.DB_HOST}:${env.DB_PORT}/${env.DB_NAME}`);
    await connectRedis();
    await redis.ping();
    logger.child('Bootstrap').info('PostgreSQL and Redis are ready');
  } catch (error) {
    // Lỗi cụ thể (sai mật khẩu, sai cổng...) được server.js ghi FATAL kèm stack; ở đây chỉ dọn kết nối.
    await Promise.allSettled([sequelize.close(), redis.isOpen ? redis.quit() : Promise.resolve()]);
    throw error;
  }
}
