import { Sequelize } from 'sequelize';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { env } from './env.js';
import { RequestContextStore } from '../shared/context/request-context.js';
import { logger } from '../shared/utils/logger.js';

// Cột TIMESTAMP WITHOUT TIME ZONE (OID 1114) được ghi theo UTC (timezone '+00:00' bên dưới),
// nên phải đọc lại theo UTC. Mặc định thư viện pg đọc theo giờ máy -> máy +07:00 bị lệch 7 tiếng.
pg.types.setTypeParser(1114, (value) => (value == null ? null : new Date(`${value.replace(' ', 'T')}Z`)));

// Sequelize dùng pool riêng; chỉ ánh xạ DB có sẵn, không gọi sync/alter để sửa schema.
function traceDatabaseQuery(sql, durationMs) {
  const route = RequestContextStore.get()?.dbTraceRoute;
  if (!route || !Number.isFinite(durationMs)) return;
  const query = String(sql ?? '');
  const operation = /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH)\b/i.exec(query)?.[1]?.toUpperCase() ?? 'QUERY';
  const tables = [...query.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:[\x22]?hrmss[\x22]?\.)?[\x22]?([a-z_][a-z0-9_]*)[\x22]?/gi)]
    .map((match) => match[1].toLowerCase());
  const normalized = query.replace(/'(?:''|[^'])*'/g, '?').replace(/\b\d+(?:\.\d+)?\b/g, '?').replace(/\s+/g, ' ').trim();
  const queryId = createHash('sha256').update(normalized).digest('hex').slice(0, 10);
  logger.databaseTrace(route, queryId, operation, [...new Set(tables)], durationMs);
}

export function createSequelize(url) {
  const options = {
    dialect: 'postgres',
    benchmark: true,
    logging: traceDatabaseQuery,
    timezone: '+00:00',
    pool: { max: 10, min: 0, acquire: 10000, idle: 10000 },
    dialectOptions: { connectionTimeoutMillis: 10000, query_timeout: 15000, options: '-c jit=off' },
    define: { schema: 'hrmss', timestamps: false, freezeTableName: true },
  };
  return url ? new Sequelize(url, options) : new Sequelize(env.DB_NAME, env.DB_USER, env.DB_PASSWORD,
    { ...options, host: env.DB_HOST, port: env.DB_PORT });
}
export const sequelize = createSequelize();
