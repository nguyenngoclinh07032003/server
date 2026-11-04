import { logger, errorFields } from '../utils/logger.js';
import { AppError } from '../utils/app-error.js';

// Trả lỗi 404 khi không có tuyến API khớp yêu cầu.
export function notFound(_req, _res, next) {
  next(new AppError(404, 'NOT_FOUND', 'Không tìm thấy API.'));
}

// Chuẩn hóa lỗi theo hợp đồng API; che chi tiết lỗi nội bộ và thông tin nhạy cảm.
export function errorHandler(error, _req, res, _next) {
  if (res.headersSent) return _next(error);
  let safe = error;
  if (error.type === 'entity.parse.failed') {
    safe = new AppError(400, 'INVALID_JSON', 'JSON không hợp lệ.');
  } else if (error.type === 'entity.too.large') {
    safe = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Dữ liệu vượt giới hạn.');
  } else if (error.name === 'SequelizeUniqueConstraintError' || error.code === '23505') {
    safe = new AppError(409, 'RESOURCE_CONFLICT', 'Dữ liệu đã tồn tại.');
  } else if (error.name === 'SequelizeForeignKeyConstraintError' || error.code === '23503') {
    safe = new AppError(409, 'FOREIGN_KEY_VIOLATION', 'Dữ liệu liên kết khóa ngoại không hợp lệ hoặc đang được tham chiếu.');
  } else if (!(error instanceof AppError)) {
    logger.error('http.unhandled_error', errorFields(error));
    safe = new AppError(500, 'INTERNAL_ERROR', 'Có lỗi hệ thống.');
  }
  res.status(safe.status).json({
    success: false,
    code: safe.code,
    message: safe.message,
    data: null,
    errors: safe.details,
  });
}
