import { logger } from '../utils/logger.js';
import { AppError } from '../utils/app-error.js';

const log = logger.child('ErrorHandler');

// Trả lỗi 404 khi không có tuyến API khớp yêu cầu.
export function notFound(_req, _res, next) {
  next(new AppError(404, 'NOT_FOUND', 'Không tìm thấy API.'));
}

/** SQLSTATE PostgreSQL của lỗi Sequelize/pg, nếu lấy được. */
const sqlState = (error) => error.parent?.code ?? error.original?.code ?? (/^[0-9A-Z]{5}$/.test(error.code ?? '') ? error.code : undefined);

/**
 * Ánh xạ mọi lỗi về một AppError an toàn để trả client, kèm `tag`/`sourceCode` để ghi log.
 * Lỗi database gắn tag DB và giữ thông báo gốc (tên constraint) - CHỈ trong log, không
 * bao giờ trong response, để client không đọc ngược được schema.
 */
function resolve(error) {
  if (error instanceof AppError) {
    return { safe: error, tag: 'HTTP', sourceCode: String(error.status) };
  }
  if (error.type === 'entity.parse.failed') {
    return { safe: new AppError(400, 'INVALID_JSON', 'JSON không hợp lệ.'), tag: 'HTTP', sourceCode: '400' };
  }
  if (error.type === 'entity.too.large') {
    return { safe: new AppError(413, 'PAYLOAD_TOO_LARGE', 'Dữ liệu vượt giới hạn.'), tag: 'HTTP', sourceCode: '413' };
  }
  if (error.name === 'SequelizeUniqueConstraintError' || sqlState(error) === '23505') {
    return { safe: new AppError(409, 'RESOURCE_CONFLICT', 'Dữ liệu đã tồn tại.'), tag: 'DB', sourceCode: '23505', dbError: true };
  }
  if (error.name === 'SequelizeForeignKeyConstraintError' || sqlState(error) === '23503') {
    return {
      safe: new AppError(409, 'FOREIGN_KEY_VIOLATION', 'Dữ liệu liên kết khóa ngoại không hợp lệ hoặc đang được tham chiếu.'),
      tag: 'DB', sourceCode: '23503', dbError: true,
    };
  }
  const state = sqlState(error);
  return {
    safe: new AppError(500, 'INTERNAL_ERROR', 'Có lỗi hệ thống.'),
    tag: state ? 'DB' : 'HTTP',
    sourceCode: state ?? '500',
    dbError: Boolean(state),
  };
}

/**
 * 4xx là lỗi phía client (warn); 5xx là lỗi của chúng ta (error, kèm stack). Stack chỉ
 * vào log - res.json() bên dưới không bao giờ thấy nó, nên client không moi được đường
 * dẫn file nội bộ từ một response 500.
 */
function logError(resolved, error) {
  const { safe, tag, sourceCode } = resolved;
  const entry = {
    tag,
    msg: `[${tag} ${sourceCode}] ${safe.code}`,
    code: safe.code,
    // Thông báo gốc của PostgreSQL nêu tên constraint - chỉ trong LOG.
    ...(resolved.dbError && { dbError: error.parent?.message ?? error.message }),
    ...(safe.status >= 500 && { err: error }),
  };
  if (safe.status >= 500) log.error(entry);
  else log.warn(entry);
}

// Chuẩn hóa lỗi theo hợp đồng API; che chi tiết lỗi nội bộ và thông tin nhạy cảm.
export function errorHandler(error, _req, res, next) {
  if (res.headersSent) return next(error);
  const resolved = resolve(error);
  logError(resolved, error);
  const { safe } = resolved;
  res.status(safe.status).json({
    success: false,
    code: safe.code,
    message: safe.message,
    data: null,
    errors: safe.details,
  });
}
