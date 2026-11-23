// Che dữ liệu nhạy cảm trước khi bất kỳ giá trị nào chạm tới log.
// Không phụ thuộc logger nên error-handler, mapper hay test đều dùng lại được.

// REDACTED: chuỗi thay thế giá trị nhạy cảm trong log (vd. "password": "[REDACTED]").
export const REDACTED = '[REDACTED]';

// SENSITIVE_KEYS: danh sách tên trường nhạy cảm; Object.freeze khóa danh sách, lúc chạy không ai thêm/bớt được.
/**
 * Key bị che ở MỌI độ sâu. Lưu ở dạng đã chuẩn hóa (chữ thường, bỏ '-' và '_'),
 * nên một mục 'passwordhash' khớp cả password_hash, passwordHash, PASSWORD-HASH.
 */
export const SENSITIVE_KEYS = Object.freeze([
  // Thông tin đăng nhập
  'password', 'passwordhash', 'currentpassword', 'oldpassword', 'newpassword', 'confirmpassword',
  // Token, phiên, mã OTP
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'jwt', 'authorization', 'cookie', 'setcookie',
  'apikey', 'apisecret', 'secret', 'otp', 'resetcode', 'qrtoken',
  // PII theo AGENTS.md §5 và §12.2: không ghi email, SĐT, CCCD, địa chỉ, tài khoản ngân hàng
  'email', 'phone', 'phonenumber', 'citizenid', 'idcardnumber', 'nationalid', 'dateofbirth',
  'address', 'fulladdress', 'addressline', 'bankaccount', 'bankname', 'cardnumber',
]);

// MAX_DEPTH: chỉ đi sâu tối đa 8 tầng object lồng nhau, tránh tốn thời gian / lặp vô hạn.
const MAX_DEPTH = 8;
// MAX_TEXT: chuỗi dài hơn 2000 ký tự bị cắt bớt để dòng log không phình to.
const MAX_TEXT = 2000;

// Các regex (mẫu kiểm tra chuỗi) dưới đây tìm bí mật lẫn trong văn bản; cờ "g" = thay tất cả chỗ khớp.
// JWT_PATTERN: 3 đoạn ký tự base64url ngăn bởi dấu chấm, đoạn đầu luôn bắt đầu bằng "eyJ".
/** JWT lẫn trong văn bản tự do, ví dụ "Bearer eyJhbGciOi...". */
const JWT_PATTERN = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
/** user:password trong connection string - pg/redis nhúng nguyên URL vào thông báo lỗi. */
const URL_CREDENTIALS_PATTERN = /\/\/[^/\s:@]+:[^/\s@]+@/g;
// EMAIL_PATTERN: dạng "tên@tên-miền.đuôi".
/** Email trong văn bản tự do (lỗi SMTP thường nêu địa chỉ người nhận) - PII, AGENTS.md §5. */
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// HEX_TOKEN_PATTERN: đúng 64 ký tự 0-9/a-f đứng riêng (\b = ranh giới từ); cờ "i" = không phân biệt hoa thường.
/** Refresh token của HRMSS: 32 byte ngẫu nhiên dạng 64 ký tự hex. */
const HEX_TOKEN_PATTERN = /\b[a-f0-9]{64}\b/gi;
// CONTROL_PATTERN: ký tự điều khiển mã 0x00-0x1F và 0x7F-0x9F (gồm \r, \n, ESC của chuỗi màu ANSI).
/**
 * Chống Log Injection / Log Forging (AGENTS.md §12.2): CR/LF, ký tự điều khiển, chuỗi ANSI
 * và Unicode bidi override. Không có bước này, chế độ pretty in nguyên '\r\n' và kẻ tấn
 * công giả được một dòng log hoàn chỉnh.
 */
const CONTROL_PATTERN = /[\x00-\x1F\x7F-\x9F]/g;
// BIDI_PATTERN: ký tự Unicode vô hình đảo chiều chữ (U+202A-202E, U+2066-2069), dùng để làm dòng log hiện sai thứ tự.
const BIDI_PATTERN = /[‪-‮⁦-⁩]/g;

// normalizeKey: chuẩn hóa tên trường (chữ thường, bỏ "-" và "_") để "password_hash" và "passwordHash" như nhau.
const normalizeKey = (key) => key.toLowerCase().replace(/[-_]/g, '');
// SENSITIVE_SET: tập tên trường nhạy cảm đã chuẩn hóa, tra cứu nhanh bằng .has().
const SENSITIVE_SET = new Set(SENSITIVE_KEYS.map(normalizeKey));
// isSensitiveKey: true nếu tên trường thuộc danh sách nhạy cảm (giá trị của nó sẽ bị che).
export const isSensitiveKey = (key) => SENSITIVE_SET.has(normalizeKey(key));

/** Che JWT, refresh token, credentials trong URL rồi khử ký tự điều khiển. */
// multiline = true: giữ ký tự xuống dòng (dùng cho stack trace của lỗi).
export function redactText(value, { multiline = false } = {}) {
  // masked: chuỗi sau khi thay các bí mật bằng chữ che.
  const masked = String(value)
    // JWT -> [REDACTED].
    .replace(JWT_PATTERN, REDACTED)
    // Refresh token 64 ký tự hex -> [REDACTED].
    .replace(HEX_TOKEN_PATTERN, REDACTED)
    // "//user:pass@" trong chuỗi kết nối -> "//***:***@".
    .replace(URL_CREDENTIALS_PATTERN, '//***:***@')
    // Email -> [EMAIL] (không ghi dữ liệu cá nhân xuống log).
    .replace(EMAIL_PATTERN, '[EMAIL]')
    // Xóa hẳn ký tự đảo chiều chữ.
    .replace(BIDI_PATTERN, '');
  // Stack trace cần giữ xuống dòng để đọc được; mọi ký tự điều khiển khác vẫn bị bỏ.
  const cleaned = multiline
    ? masked.split('\n').map((line) => line.replace(CONTROL_PATTERN, ' ')).join('\n')
    : masked.replace(CONTROL_PATTERN, ' ');
  // Dài quá MAX_TEXT thì cắt và thêm "…" ở cuối; không thì trả nguyên.
  return cleaned.length > MAX_TEXT ? `${cleaned.slice(0, MAX_TEXT)}…` : cleaned;
}

/** Mã lỗi (SQLSTATE, ECONNREFUSED...) - chỉ giữ dạng mã ngắn an toàn. */
// Chỉ nhận chuỗi gồm chữ/số/"_" "." "-" dài 1-40 ký tự; khác đi thì undefined (bỏ qua).
const safeCode = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(value) ? value : undefined;

/**
 * Lỗi chỉ giữ name / code / message / stack (đã che). Không đi vào `sql`, `parameters`,
 * `parent`, `original` của Sequelize: các trường đó chứa câu SQL và giá trị tham số thật.
 */
// depth: đang ở tầng lồng thứ mấy; seen: các object đã duyệt (chống lặp vòng).
function redactError(error, depth, seen) {
  // out: bản lỗi rút gọn sẽ ghi log.
  const out = {
    // Tên loại lỗi (vd. TypeError, SequelizeUniqueConstraintError).
    name: error.name,
    // Thông báo lỗi đã che bí mật.
    message: redactText(error.message ?? ''),
  };
  // code: mã lỗi an toàn, lấy ở lỗi chính hoặc lỗi gốc bên trong (parent/original của Sequelize).
  const code = safeCode(error.code) ?? safeCode(error.parent?.code) ?? safeCode(error.original?.code);
  // Có mã thì ghi vào.
  if (code) out.code = code;
  // Lỗi có mã HTTP (AppError) thì ghi status.
  if (typeof error.status === 'number') out.status = error.status;
  // Có stack (vết các hàm gây lỗi) thì ghi, giữ xuống dòng cho dễ đọc.
  if (error.stack) out.stack = redactText(error.stack, { multiline: true });
  // Có lỗi nguyên nhân (cause) thì làm sạch tiếp nó, sâu thêm một tầng.
  if (error.cause !== undefined) out.cause = redact(error.cause, depth + 1, seen);
  // Trả bản lỗi đã làm sạch.
  return out;
}

/**
 * Làm sạch đệ quy mọi giá trị trước khi ghi log. Xử lý string, Error, Date, Buffer, Map,
 * Set, mảng, object lồng nhau và tham chiếu vòng.
 */
// input: giá trị bất kỳ; depth: tầng lồng hiện tại; seen: WeakSet ghi nhớ object đã duyệt để phát hiện tham chiếu vòng.
export function redact(input, depth = 0, seen = new WeakSet()) {
  // Chuỗi -> che bí mật trong chuỗi.
  if (typeof input === 'string') return redactText(input);
  // Số nguyên lớn (bigint) -> đổi sang chuỗi (JSON không ghi được bigint).
  if (typeof input === 'bigint') return input.toString();
  // Hàm / symbol -> bỏ (không có ý nghĩa trong log).
  if (typeof input === 'function' || typeof input === 'symbol') return undefined;
  // null, số, true/false, undefined -> giữ nguyên.
  if (input === null || typeof input !== 'object') return input;

  // Lồng quá sâu -> dừng.
  if (depth >= MAX_DEPTH) return '[Max depth exceeded]';
  // Đã gặp object này rồi (tham chiếu vòng) -> dừng để không lặp vô hạn.
  if (seen.has(input)) return '[Circular]';
  // Đánh dấu đã duyệt object này.
  seen.add(input);

  // Lỗi -> chỉ giữ các trường an toàn.
  if (input instanceof Error) return redactError(input, depth, seen);
  // Ngày -> chuỗi ISO (ngày không hợp lệ thì ghi 'Invalid Date').
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? 'Invalid Date' : input.toISOString();
  // Dữ liệu nhị phân (vd. file ảnh) -> chỉ ghi kích thước, không ghi nội dung.
  if (Buffer.isBuffer(input)) return `[Buffer: ${input.length} bytes]`;
  // Map -> chỉ ghi số phần tử.
  if (input instanceof Map) return `[Map: ${input.size} entries]`;
  // Set -> chỉ ghi số phần tử.
  if (input instanceof Set) return `[Set: ${input.size} entries]`;
  // Mảng -> làm sạch từng phần tử.
  if (Array.isArray(input)) return input.map((item) => redact(item, depth + 1, seen));

  // out: object mới đã làm sạch (không sửa object gốc).
  const out = {};
  // Duyệt từng cặp tên trường - giá trị.
  for (const [key, value] of Object.entries(input)) {
    // Tên trường nhạy cảm -> thay bằng [REDACTED]; không thì làm sạch tiếp giá trị bên trong.
    out[key] = isSensitiveKey(key) ? REDACTED : redact(value, depth + 1, seen);
  }
  // Trả object đã làm sạch.
  return out;
}
