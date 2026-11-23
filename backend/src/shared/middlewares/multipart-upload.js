// multer: thư viện đọc request dạng multipart/form-data (kiểu app dùng khi gửi kèm file ảnh/Excel).
import multer from 'multer';
// Lớp lỗi chuẩn để trả lỗi upload (413, 415, 400) theo mẫu chung.
import { AppError } from '../utils/app-error.js';

// Kích thước tối đa của trường "data" (JSON), bằng giới hạn body JSON của app.
// 32 * 1024 byte = 32 KB, khớp express.json({ limit: "32kb" }) trong app.js.
const MAX_DATA_BYTES = 32 * 1024;

// Đọc multipart vào bộ nhớ (không ghi đĩa tạm) và đổi lỗi multer sang lỗi API.
// field: tên trường chứa file; maxFiles/maxBytes: số file và dung lượng tối đa mỗi file; fields/fieldSize: số trường chữ và độ dài tối đa.
function createParser({ field, maxFiles, maxBytes, fields, fieldSize }) {
  // parse: middleware của multer, nhận tối đa maxFiles file ở đúng trường `field`.
  const parse = multer({
    // memoryStorage: giữ file trong RAM (req.files[i].buffer) để service kiểm tra/nén rồi mới lưu.
    storage: multer.memoryStorage(),
    // limits: chặn ngay khi vượt giới hạn, chống gửi file khổng lồ làm tràn bộ nhớ.
    // parts = tổng số phần (file + trường chữ) được phép trong một request.
    limits: { fileSize: maxBytes, files: maxFiles, fields, fieldSize, parts: maxFiles + fields },
  }).array(field, maxFiles);
  // sizeLabel: dung lượng tối đa đổi ra MB (1048576 byte = 1 MB) để ghi vào câu báo lỗi.
  const sizeLabel = `${Math.round(maxBytes / 1048576)} MB`;
  // Trả middleware: chạy multer, rồi xem multer có báo lỗi không.
  return (req, res, next) => parse(req, res, (error) => {
    // Đọc thành công -> đi tiếp.
    if (!error) return next();
    // Có file vượt dung lượng -> 413 FILE_TOO_LARGE.
    if (error.code === 'LIMIT_FILE_SIZE') return next(new AppError(413, 'FILE_TOO_LARGE', `Each file must be at most ${sizeLabel}.`));
    // Gửi quá nhiều file hoặc gửi file ở sai tên trường -> 400 INVALID_UPLOAD.
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
      return next(new AppError(400, 'INVALID_UPLOAD', `Send at most ${maxFiles} file(s) in the "${field}" field.`));
    }
    // Các lỗi đọc khác (dữ liệu hỏng, quá nhiều trường...) -> 400 chung.
    return next(new AppError(400, 'INVALID_UPLOAD', 'Could not read the uploaded data.'));
  });
}

// Nhận file multipart ở đúng một trường, giới hạn số file và kích thước.
// Kiểm tra nội dung file (đúng là ảnh/Excel) làm ở tầng service theo byte đầu file.
export function multipartFiles({ field, maxFiles, maxBytes }) {
  // parse: bộ đọc cho phép tối đa 5 trường chữ, mỗi trường tối đa 1024 byte.
  const parse = createParser({ field, maxFiles, maxBytes, fields: 5, fieldSize: 1024 });
  // Middleware chạy cho mỗi request.
  return (req, res, next) => {
    // Request không gửi dạng multipart/form-data -> 415 (sai kiểu dữ liệu).
    if (!req.is('multipart/form-data')) {
      return next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send files using multipart/form-data.'));
    }
    // Đúng kiểu -> để multer đọc file.
    return parse(req, res, next);
  };
}

// Cho API tạo/sửa nhận cùng lúc dữ liệu và file: gửi JSON như cũ, hoặc multipart gồm
// trường "data" (chuỗi JSON, cùng nội dung body JSON) + file ở trường `field`.
// Sau middleware: req.body là object từ "data" ({} nếu không gửi), req.files là danh sách file ([] nếu không có).
export function optionalMultipartJson({ field, maxFiles, maxBytes }) {
  // parse: bộ đọc chỉ cho đúng 1 trường chữ ("data"), dài tối đa 32 KB.
  const parse = createParser({ field, maxFiles, maxBytes, fields: 1, fieldSize: MAX_DATA_BYTES });
  // Middleware chạy cho mỗi request.
  return (req, res, next) => {
    // App gửi JSON thường (không kèm file) -> giữ nguyên req.body, đặt req.files rỗng.
    if (!req.is('multipart/form-data')) {
      // Mảng rỗng để controller luôn dùng được req.files mà không cần kiểm tra undefined.
      req.files = [];
      // Đi tiếp với body JSON như cũ.
      return next();
    }
    // Là multipart -> cho multer đọc, rồi xử lý trường "data".
    return parse(req, res, (error) => {
      // multer báo lỗi (đã đổi sang AppError) -> chuyển cho error-handler.
      if (error) return next(error);
      // try/catch: parseDataField có thể ném lỗi khi "data" không phải JSON object.
      try {
        // Thay req.body bằng object đọc từ chuỗi JSON trong trường "data".
        req.body = parseDataField(req.body);
        // Đọc xong -> đi tiếp.
        return next();
      } catch (invalid) {
        // "data" sai -> chuyển lỗi 400 cho error-handler.
        return next(invalid);
      }
    });
  };
}

// Các trường chữ của multipart chỉ được có "data": chuỗi JSON object (không gửi thì là {}).
function parseDataField(body) {
  // invalidData: lỗi 400 dùng chung cho mọi trường hợp "data" không hợp lệ.
  const invalidData = new AppError(400, 'INVALID_UPLOAD', 'The "data" field must be a JSON object string.');
  // Tách trường "data" ra; others = các trường chữ khác (không được phép).
  const { data, ...others } = body ?? {};
  // Có trường chữ lạ ngoài "data" -> báo lỗi.
  if (Object.keys(others).length > 0) throw invalidData;
  // Không gửi "data" -> body rỗng {}.
  if (data === undefined) return {};
  // value: object đọc được từ chuỗi JSON.
  let value;
  // JSON.parse ném lỗi nếu chuỗi không phải JSON hợp lệ.
  try {
    // Đổi chuỗi JSON thành object.
    value = JSON.parse(data);
  } catch {
    // Chuỗi hỏng -> lỗi 400.
    throw invalidData;
  }
  // Chỉ nhận object thường: null, số, chuỗi hay mảng đều bị từ chối.
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalidData;
  // Trả object để gán vào req.body.
  return value;
}
