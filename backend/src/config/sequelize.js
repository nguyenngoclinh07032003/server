import { Sequelize } from 'sequelize';
import { env } from './env.js';

// Sequelize dùng pool riêng; chỉ ánh xạ DB có sẵn, không gọi sync/alter để sửa schema.
export function createSequelize(url) {
  const options = {
    dialect: 'postgres', logging: false, timezone: '+00:00',
    pool: { max: 10, min: 0, acquire: 3000, idle: 10000 },
    dialectOptions: { connectionTimeoutMillis: 3000, query_timeout: 3000 },
    define: { schema: 'hrmss', timestamps: false, freezeTableName: true },
  };
  return url ? new Sequelize(url, options) : new Sequelize(env.DB_NAME, env.DB_USER, env.DB_PASSWORD,
    { ...options, host: env.DB_HOST, port: env.DB_PORT });
}
export const sequelize = createSequelize();
