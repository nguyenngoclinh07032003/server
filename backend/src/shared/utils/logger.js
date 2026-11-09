import { env } from '../../config/env.js';
import { AppLogger } from '../logger/app-logger.js';

export {
  AppLogger,
  AUTH_ACTIONS,
  CACHE_ACTIONS,
  CRUD_OPERATIONS,
  SQL_OPERATIONS,
  TX_ACTIONS,
  elapsedMs,
  vietnamTime,
} from '../logger/app-logger.js';
export { RequestContextStore } from '../context/request-context.js';
export { redact, redactText } from './redact.js';

/**
 * Logger gốc của toàn bộ backend, cấu hình theo .env:
 *   LOG_LEVEL   trace | debug | info | warn | error | fatal | silent
 *   LOG_PRETTY  true  -> dòng có màu theo cột (dev)
 *               false -> JSON một dòng (production, Docker)
 *
 * Mỗi module tạo logger con của riêng mình: `const log = logger.child('SessionService')`.
 */
export const logger = AppLogger.create({ level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });
