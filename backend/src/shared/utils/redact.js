// Che dữ liệu nhạy cảm trước khi bất kỳ giá trị nào chạm tới log.
// Không phụ thuộc logger nên error-handler, mapper hay test đều dùng lại được.

export const REDACTED = '[REDACTED]';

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

const MAX_DEPTH = 8;
const MAX_TEXT = 2000;

/** JWT lẫn trong văn bản tự do, ví dụ "Bearer eyJhbGciOi...". */
const JWT_PATTERN = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
/** user:password trong connection string - pg/redis nhúng nguyên URL vào thông báo lỗi. */
const URL_CREDENTIALS_PATTERN = /\/\/[^/\s:@]+:[^/\s@]+@/g;
/** Email trong văn bản tự do (lỗi SMTP thường nêu địa chỉ người nhận) - PII, AGENTS.md §5. */
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Refresh token của HRMSS: 32 byte ngẫu nhiên dạng 64 ký tự hex. */
const HEX_TOKEN_PATTERN = /\b[a-f0-9]{64}\b/gi;
/**
 * Chống Log Injection / Log Forging (AGENTS.md §12.2): CR/LF, ký tự điều khiển, chuỗi ANSI
 * và Unicode bidi override. Không có bước này, chế độ pretty in nguyên '\r\n' và kẻ tấn
 * công giả được một dòng log hoàn chỉnh.
 */
const CONTROL_PATTERN = /[\x00-\x1F\x7F-\x9F]/g;
const BIDI_PATTERN = /[‪-‮⁦-⁩]/g;

const normalizeKey = (key) => key.toLowerCase().replace(/[-_]/g, '');
const SENSITIVE_SET = new Set(SENSITIVE_KEYS.map(normalizeKey));
export const isSensitiveKey = (key) => SENSITIVE_SET.has(normalizeKey(key));

/** Che JWT, refresh token, credentials trong URL rồi khử ký tự điều khiển. */
export function redactText(value, { multiline = false } = {}) {
  const masked = String(value)
    .replace(JWT_PATTERN, REDACTED)
    .replace(HEX_TOKEN_PATTERN, REDACTED)
    .replace(URL_CREDENTIALS_PATTERN, '//***:***@')
    .replace(EMAIL_PATTERN, '[EMAIL]')
    .replace(BIDI_PATTERN, '');
  // Stack trace cần giữ xuống dòng để đọc được; mọi ký tự điều khiển khác vẫn bị bỏ.
  const cleaned = multiline
    ? masked.split('\n').map((line) => line.replace(CONTROL_PATTERN, ' ')).join('\n')
    : masked.replace(CONTROL_PATTERN, ' ');
  return cleaned.length > MAX_TEXT ? `${cleaned.slice(0, MAX_TEXT)}…` : cleaned;
}

/** Mã lỗi (SQLSTATE, ECONNREFUSED...) - chỉ giữ dạng mã ngắn an toàn. */
const safeCode = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(value) ? value : undefined;

/**
 * Lỗi chỉ giữ name / code / message / stack (đã che). Không đi vào `sql`, `parameters`,
 * `parent`, `original` của Sequelize: các trường đó chứa câu SQL và giá trị tham số thật.
 */
function redactError(error, depth, seen) {
  const out = {
    name: error.name,
    message: redactText(error.message ?? ''),
  };
  const code = safeCode(error.code) ?? safeCode(error.parent?.code) ?? safeCode(error.original?.code);
  if (code) out.code = code;
  if (typeof error.status === 'number') out.status = error.status;
  if (error.stack) out.stack = redactText(error.stack, { multiline: true });
  if (error.cause !== undefined) out.cause = redact(error.cause, depth + 1, seen);
  return out;
}

/**
 * Làm sạch đệ quy mọi giá trị trước khi ghi log. Xử lý string, Error, Date, Buffer, Map,
 * Set, mảng, object lồng nhau và tham chiếu vòng.
 */
export function redact(input, depth = 0, seen = new WeakSet()) {
  if (typeof input === 'string') return redactText(input);
  if (typeof input === 'bigint') return input.toString();
  if (typeof input === 'function' || typeof input === 'symbol') return undefined;
  if (input === null || typeof input !== 'object') return input;

  if (depth >= MAX_DEPTH) return '[Max depth exceeded]';
  if (seen.has(input)) return '[Circular]';
  seen.add(input);

  if (input instanceof Error) return redactError(input, depth, seen);
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? 'Invalid Date' : input.toISOString();
  if (Buffer.isBuffer(input)) return `[Buffer: ${input.length} bytes]`;
  if (input instanceof Map) return `[Map: ${input.size} entries]`;
  if (input instanceof Set) return `[Set: ${input.size} entries]`;
  if (Array.isArray(input)) return input.map((item) => redact(item, depth + 1, seen));

  const out = {};
  for (const [key, value] of Object.entries(input)) {
    out[key] = isSensitiveKey(key) ? REDACTED : redact(value, depth + 1, seen);
  }
  return out;
}
