import { env } from '../../config/env.js';
import { AppLogger } from '../logger/app-logger.js';

// Xuất lại các hằng/hàm của app-logger để module khác chỉ cần import từ một chỗ (shared/utils/logger.js).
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
// Xuất lại kho ngữ cảnh request (requestId, userId).
export { RequestContextStore } from '../context/request-context.js';
// Xuất lại hàm che dữ liệu nhạy cảm trước khi ghi log.
export { redact, redactText } from './redact.js';

/**
 * Logger gốc của toàn bộ backend, cấu hình theo .env:
 *   LOG_LEVEL   trace | debug | info | warn | error | fatal | silent
 *   LOG_PRETTY  true  -> dòng có màu theo cột (dev)
 *               false -> JSON một dòng (production, Docker)
 *
 * Mỗi module tạo logger con của riêng mình: `const log = logger.child('SessionService')`.
 */
// logger: tạo một lần khi khởi động, cả backend dùng chung.
export const logger = AppLogger.create({ level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });
