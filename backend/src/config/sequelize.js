import { Sequelize } from 'sequelize';
import pg from 'pg';
import { env } from './env.js';

// Cột TIMESTAMP WITHOUT TIME ZONE (OID 1114) được ghi theo UTC (timezone '+00:00' bên dưới),
// nên phải đọc lại theo UTC. Mặc định thư viện pg đọc theo giờ máy -> máy +07:00 bị lệch 7 tiếng.
pg.types.setTypeParser(1114, (value) => (value == null ? null : new Date(`${value.replace(' ', 'T')}Z`)));

// Sequelize dùng pool riêng; chỉ ánh xạ DB có sẵn, không gọi sync/alter để sửa schema.
export function createSequelize(url) {
  const options = {
    dialect: 'postgres', logging: false, timezone: '+00:00',
    pool: { max: 10, min: 0, acquire: 10000, idle: 10000 },
    dialectOptions: { connectionTimeoutMillis: 10000, query_timeout: 15000, options: '-c jit=off' },
    define: { schema: 'hrmss', timestamps: false, freezeTableName: true },
  };
  return url ? new Sequelize(url, options) : new Sequelize(env.DB_NAME, env.DB_USER, env.DB_PASSWORD,
    { ...options, host: env.DB_HOST, port: env.DB_PORT });
}
export const sequelize = createSequelize();
