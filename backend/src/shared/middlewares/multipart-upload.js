import multer from 'multer';
import { AppError } from '../utils/app-error.js';

// Kích thước tối đa của trường "data" (JSON), bằng giới hạn body JSON của app.
// 32 * 1024 byte = 32 KB, khớp express.json({ limit: "32kb" }) trong app.js.
const MAX_DATA_BYTES = 32 * 1024;

// Đọc multipart vào bộ nhớ (không ghi đĩa tạm) và đổi lỗi multer sang lỗi API.
// field: tên trường chứa file; maxFiles/maxBytes: số file và dung lượng tối đa mỗi file; fields/fieldSize: số trường chữ và độ dài tối đa.
function createParser({ field, maxFiles, maxBytes, fields, fieldSize }) {
  const parse = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: maxFiles, fields, fieldSize, parts: maxFiles + fields },
  }).array(field, maxFiles);
  const sizeLabel = `${Math.round(maxBytes / 1048576)} MB`;
  return (req, res, next) => parse(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') return next(new AppError(413, 'FILE_TOO_LARGE', `Each file must be at most ${sizeLabel}.`));
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
      return next(new AppError(400, 'INVALID_UPLOAD', `Send at most ${maxFiles} file(s) in the "${field}" field.`));
    }
    return next(new AppError(400, 'INVALID_UPLOAD', 'Could not read the uploaded data.'));
  });
}

// Nhận file multipart ở đúng một trường, giới hạn số file và kích thước.
// Kiểm tra nội dung file (đúng là ảnh/Excel) làm ở tầng service theo byte đầu file.
export function multipartFiles({ field, maxFiles, maxBytes }) {
  const parse = createParser({ field, maxFiles, maxBytes, fields: 5, fieldSize: 1024 });
  return (req, res, next) => {
    if (!req.is('multipart/form-data')) {
      return next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send files using multipart/form-data.'));
    }
    return parse(req, res, next);
  };
}

// Cho API tạo/sửa nhận cùng lúc dữ liệu và file: gửi JSON như cũ, hoặc multipart gồm
// trường "data" (chuỗi JSON, cùng nội dung body JSON) + file ở trường `field`.
// Sau middleware: req.body là object từ "data" ({} nếu không gửi), req.files là danh sách file ([] nếu không có).
export function optionalMultipartJson({ field, maxFiles, maxBytes }) {
  const parse = createParser({ field, maxFiles, maxBytes, fields: 1, fieldSize: MAX_DATA_BYTES });
  return (req, res, next) => {
    if (!req.is('multipart/form-data')) {
      req.files = [];
      return next();
    }
    return parse(req, res, (error) => {
      if (error) return next(error);
      try {
        req.body = parseDataField(req.body);
        return next();
      } catch (invalid) {
        return next(invalid);
      }
    });
  };
}

// Các trường chữ của multipart chỉ được có "data": chuỗi JSON object (không gửi thì là {}).
function parseDataField(body) {
  const invalidData = new AppError(400, 'INVALID_UPLOAD', 'The "data" field must be a JSON object string.');
  const { data, ...others } = body ?? {};
  if (Object.keys(others).length > 0) throw invalidData;
  if (data === undefined) return {};
  let value;
  try {
    value = JSON.parse(data);
  } catch {
    throw invalidData;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalidData;
  return value;
}
