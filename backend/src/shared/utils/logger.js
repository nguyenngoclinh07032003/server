// env: cấu hình đã kiểm tra từ file .env (lấy LOG_LEVEL, LOG_PRETTY).
import { env } from '../../config/env.js';
// AppLogger: lớp logger của dự án (ghi log JSON có cấu trúc, tự che dữ liệu nhạy cảm).
import { AppLogger } from '../logger/app-logger.js';

// Xuất lại các hằng/hàm của app-logger để module khác chỉ cần import từ một chỗ (shared/utils/logger.js).
export {
  // Lớp logger.
  AppLogger,
  // Danh sách sự kiện đăng nhập/bảo mật hợp lệ (LOGIN_SUCCESS...).
  AUTH_ACTIONS,
  // Các hành động cache (HIT, MISS, SET, DELETE).
  CACHE_ACTIONS,
  // Các thao tác dữ liệu (CREATE, READ, UPDATE, DELETE, RESTORE).
  CRUD_OPERATIONS,
  // Các loại câu SQL (SELECT, INSERT, UPDATE, DELETE).
  SQL_OPERATIONS,
  // Các bước transaction (BEGIN, COMMIT, ROLLBACK).
  TX_ACTIONS,
  // Hàm tính thời gian đã trôi qua (ms).
  elapsedMs,
  // Hàm lấy giờ Việt Nam dạng chuỗi.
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
