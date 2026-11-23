// Logger chung: ghi mọi lỗi xuống log (chi tiết chỉ nằm trong log, không gửi cho app).
import { logger } from '../utils/logger.js';
// Lớp lỗi chuẩn của dự án: lỗi do code chủ động ném (401, 403, 404, 400...).
import { AppError } from '../utils/app-error.js';

// log: logger con mang nhãn 'ErrorHandler'.
const log = logger.child('ErrorHandler');

// Trả lỗi 404 khi không có tuyến API khớp yêu cầu.
// Được gắn cuối cùng trong app.js: request đi qua hết các route mà không khớp thì rơi vào đây.
export function notFound(_req, _res, next) {
  // Tạo lỗi 404 rồi chuyển cho errorHandler bên dưới định dạng.
  next(new AppError(404, 'NOT_FOUND', 'API not found.'));
}

/** SQLSTATE PostgreSQL của lỗi Sequelize/pg, nếu lấy được. */
// sqlState: lấy mã lỗi 5 ký tự của PostgreSQL (vd. 23505 = trùng dữ liệu) từ error.parent / error.original / error.code.
// Regex /^[0-9A-Z]{5}$/ (mẫu kiểm tra chuỗi) đảm bảo error.code đúng dạng mã SQLSTATE; không khớp thì undefined.
const sqlState = (error) => error.parent?.code ?? error.original?.code ?? (/^[0-9A-Z]{5}$/.test(error.code ?? '') ? error.code : undefined);

/**
 * Ánh xạ mọi lỗi về một AppError an toàn để trả client, kèm `tag`/`sourceCode` để ghi log.
 * Lỗi database gắn tag DB và giữ thông báo gốc (tên constraint) - CHỈ trong log, không
 * bao giờ trong response, để client không đọc ngược được schema.
 */
function resolve(error) {
  // Lỗi do code chủ động ném (AppError) -> giữ nguyên, đã an toàn để trả cho app.
  if (error instanceof AppError) {
    // safe: lỗi trả app; tag 'HTTP' + sourceCode (mã HTTP dạng chuỗi) chỉ dùng cho log.
    return { safe: error, tag: 'HTTP', sourceCode: String(error.status) };
  }
  // App gửi body không phải JSON hợp lệ (express.json không đọc được) -> 400 INVALID_JSON.
  if (error.type === 'entity.parse.failed') {
    return { safe: new AppError(400, 'INVALID_JSON', 'Invalid JSON.'), tag: 'HTTP', sourceCode: '400' };
  }
  // Body vượt giới hạn kích thước (32kb) -> 413 PAYLOAD_TOO_LARGE.
  if (error.type === 'entity.too.large') {
    return { safe: new AppError(413, 'PAYLOAD_TOO_LARGE', 'Payload too large.'), tag: 'HTTP', sourceCode: '413' };
  }
  // Vi phạm ràng buộc UNIQUE (23505), vd. trùng email/SĐT -> 409 "dữ liệu đã tồn tại".
  if (error.name === 'SequelizeUniqueConstraintError' || sqlState(error) === '23505') {
    // dbError: true -> logError sẽ ghi thêm thông báo gốc của DB vào log.
    return { safe: new AppError(409, 'RESOURCE_CONFLICT', 'Data already exists.'), tag: 'DB', sourceCode: '23505', dbError: true };
  }
  // Vi phạm khóa ngoại (23503): trỏ tới bản ghi không tồn tại hoặc xóa bản ghi còn được dùng -> 409.
  if (error.name === 'SequelizeForeignKeyConstraintError' || sqlState(error) === '23503') {
    return {
      // Lỗi an toàn trả app (không nêu tên bảng/ràng buộc).
      safe: new AppError(409, 'FOREIGN_KEY_VIOLATION', 'Foreign key reference is invalid or the data is still referenced.'),
      // Thông tin chỉ để ghi log.
      tag: 'DB', sourceCode: '23503', dbError: true,
    };
  }
  // state: mã SQLSTATE (nếu đây là lỗi database), dùng cho các nhánh còn lại.
  const state = sqlState(error);
  // Deadlock (40P01) / xung đột serialize (40001) / không lấy được khóa (55P03): PostgreSQL đã hủy
  // transaction và rollback sạch, chỉ cần gửi lại -> 409 thay vì 500.
  if (state === '40P01' || state === '40001' || state === '55P03') {
    return {
      // Báo app "dữ liệu vừa bị thao tác khác đổi cùng lúc, thử lại".
      safe: new AppError(409, 'CONCURRENT_UPDATE', 'The data was changed by another action at the same time. Please try again.'),
      // Ghi log kèm mã SQLSTATE thật.
      tag: 'DB', sourceCode: state, dbError: true,
    };
  }
  // Lỗi không lường trước (bug, mất kết nối...) -> 500 chung chung, giấu chi tiết.
  return {
    // Lỗi an toàn trả app.
    safe: new AppError(500, 'INTERNAL_ERROR', 'Internal server error.'),
    // Có mã SQLSTATE thì gắn tag DB, không thì HTTP.
    tag: state ? 'DB' : 'HTTP',
    // Mã nguồn lỗi để ghi log: mã SQLSTATE hoặc '500'.
    sourceCode: state ?? '500',
    // Là lỗi database thì ghi thêm thông báo gốc vào log.
    dbError: Boolean(state),
  };
}

/**
 * 4xx là lỗi phía client (warn); 5xx là lỗi của chúng ta (error, kèm stack). Stack chỉ
 * vào log - res.json() bên dưới không bao giờ thấy nó, nên client không moi được đường
 * dẫn file nội bộ từ một response 500.
 */
function logError(resolved, error) {
  // Tách các phần của kết quả resolve() để dựng dòng log.
  const { safe, tag, sourceCode } = resolved;
  // entry: nội dung dòng log.
  const entry = {
    // tag: loại lỗi (HTTP / DB), log-formatter dùng để tô màu.
    tag,
    // msg: câu tóm tắt, vd. "[DB 23505] RESOURCE_CONFLICT".
    msg: `[${tag} ${sourceCode}] ${safe.code}`,
    // code: mã lỗi trả cho app, để tìm trong log.
    code: safe.code,
    // Thông báo gốc của PostgreSQL nêu tên constraint - chỉ trong LOG.
    ...(resolved.dbError && { dbError: error.parent?.message ?? error.message }),
    // Lỗi 5xx: ghi cả object lỗi gốc (có stack) để lập trình viên sửa bug.
    ...(safe.status >= 500 && { err: error }),
  };
  // 5xx (lỗi phía server) -> mức error.
  if (safe.status >= 500) log.error(entry);
  // 4xx (lỗi phía app gửi sai) -> mức warn.
  else log.warn(entry);
}

// Chuẩn hóa lỗi theo hợp đồng API; che chi tiết lỗi nội bộ và thông tin nhạy cảm.
// Express nhận ra middleware xử lý lỗi nhờ đủ 4 tham số (error, req, res, next).
export function errorHandler(error, _req, res, next) {
  // Response đã bắt đầu gửi thì không ghi đè được -> giao lại cho Express tự xử lý.
  if (res.headersSent) return next(error);
  // resolved: lỗi đã đổi sang dạng an toàn + thông tin ghi log.
  const resolved = resolve(error);
  // Ghi log (warn hoặc error).
  logError(resolved, error);
  // safe: phần lỗi được phép gửi cho app.
  const { safe } = resolved;
  // Gửi JSON lỗi theo mẫu chung mà app đọc: { success:false, code, message, data:null, errors }.
  res.status(safe.status).json({
    // success: false -> app biết request thất bại.
    success: false,
    // code: mã lỗi để app rẽ nhánh xử lý (vd. UNAUTHENTICATED -> về màn đăng nhập).
    code: safe.code,
    // message: câu mô tả lỗi.
    message: safe.message,
    // data: luôn null khi lỗi.
    data: null,
    // errors: chi tiết từng trường sai (vd. lỗi validate), mặc định là mảng rỗng.
    errors: safe.details,
  });
}
