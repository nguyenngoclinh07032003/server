import { logger, errorFields } from '../shared/utils/logger.js';
import pg from 'pg';
import { env } from './env.js';
import { sequelize } from './sequelize.js';
import { redis, connectRedis } from './redis.js';

// Giữ ngày/giờ không có múi giờ dưới dạng chuỗi, tránh tự đổi theo múi giờ máy chạy.
pg.types.setTypeParser(1114, value => value);
pg.types.setTypeParser(1082, value => value);

// Dùng chung nhóm kết nối PostgreSQL; truy vấn mặc định trong schema hrmss, múi giờ UTC.
export const pool = new pg.Pool({host:env.DB_HOST,port:env.DB_PORT,user:env.DB_USER,
  password:env.DB_PASSWORD,database:env.DB_NAME,max:10,connectionTimeoutMillis:3000,
  query_timeout:3000,options:'-c timezone=UTC -c search_path=hrmss'});
pool.on('error', error => logger.error('postgres.pool_error', errorFields(error)));

// Kiểm tra PostgreSQL/Redis trước khi nhận request; đóng kết nối nếu khởi động thất bại.
export async function checkConnections() {
  try {
    logger.info('postgres.connecting', { host: env.DB_HOST, port: env.DB_PORT, database: env.DB_NAME,
      dbUser: env.DB_USER, schema: 'hrmss', poolMax: 10 });
    await sequelize.authenticate();
    logger.info('postgres.connected', { host: env.DB_HOST, port: env.DB_PORT, database: env.DB_NAME });
    await connectRedis();
    await redis.ping();
    logger.info('dependencies.ready');
  } catch (error) {
    logger.error('dependencies.failed', errorFields(error));
    await Promise.allSettled([sequelize.close(), redis.isOpen ? redis.quit() : Promise.resolve()]);
    throw error;
  }
}
