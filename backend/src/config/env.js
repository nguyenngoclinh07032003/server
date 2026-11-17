import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';


// Đọc .env của backend và kiểm tra cấu hình trước khi khởi động.
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });
const schema = z.object({
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  // true: log có màu theo cột cho dev; false: JSON một dòng cho production/Docker.
  // Bỏ trống thì tự chọn: development -> true, còn lại -> false.
  LOG_PRETTY: z.preprocess((value) => (value === '' ? undefined : value), z.enum(['true', 'false']).optional()),
  NODE_ENV: z.enum(['development','test','production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  CORS_ORIGIN: z
    .string()
    .default("http://localhost:5174")
    .transform((value) => value.split(",").map((item) => item.trim()).filter(Boolean))
    .pipe(z.array(z.string().url()).min(1))
    .transform((list) => list.map((item) => new URL(item).origin)),

  JWT_SECRET: z.string().default(''),
  REFRESH_COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  REFRESH_COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  DB_HOST: z.string().min(1).default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  DB_USER: z.string().min(1).default('postgres'),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string().min(1).default('hrmss'),
  REDIS_PASSWORD: z.string().optional(),
  REDIS_URL: z.string().url().refine(v => /^rediss?:\/\//.test(v), 'Expected redis:// or rediss://').default('redis://127.0.0.1:6379'),
  INSPECTION_FEE_VND: z.coerce.number().int().min(0).default(0),
  // Bán kính (mét) thợ phải ở trong để check-in tại nhà khách; 0 = tắt kiểm tra (dev / demo tại bàn).
  CHECKIN_RADIUS_M: z.coerce.number().int().min(0).max(10000).default(200),
  // Tác vụ định kỳ (tự hủy đơn quá giờ chưa có thợ, nhắc / hết hạn báo giá, cảnh báo thợ chưa xuất phát). false = tắt.
  SCHEDULER_ENABLED: z.enum(['true', 'false']).default('true'),
  // Tài khoản nhận chuyển khoản VietQR (app hiển thị QR). Để trống -> API tạo QR trả 503 VIETQR_NOT_CONFIGURED.
  VIETQR_BANK_BIN: z.string().regex(/^\d{6}$/, 'Bank BIN must be 6 digits').optional().or(z.literal('')).default(''),
  VIETQR_ACCOUNT_NO: z.string().regex(/^\d{6,19}$/, 'Account number must be 6-19 digits').optional().or(z.literal('')).default(''),
  VIETQR_ACCOUNT_NAME: z.string().max(100).optional().default(''),
  // Khóa HMAC-SHA256 của webhook SePay (tạo ở bước Bảo mật khi thêm webhook). Trống -> webhook trả 503.
  SEPAY_WEBHOOK_SECRET: z.string().optional().default(''),
  SMTP_HOST: z.string().optional().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().default(587),
  // z.coerce.boolean() biến chuỗi 'false' thành true -> dùng enum như các biến boolean khác.
  SMTP_SECURE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_FROM: z.string().optional().default('"HRMSS Support" <no-reply@hrmss.cyou>'),
  // Cloudinary (upload ảnh). Thiếu một trong ba -> API upload trả 503 UPLOAD_NOT_CONFIGURED.
  CLOUDINARY_CLOUD_NAME: z.string().trim().regex(/^[a-z0-9_-]*$/i).optional().default(''),
  CLOUDINARY_API_KEY: z.string().trim().regex(/^\d*$/).optional().default(''),
  CLOUDINARY_API_SECRET: z.string().trim().optional().default(''),
  UPLOAD_MAX_BYTES: z.coerce.number().int().min(100 * 1024).max(10 * 1024 * 1024).default(5 * 1024 * 1024),
  // Thư mục lưu ảnh dịch vụ trên VPS (đã nén WebP). Bỏ trống = backend/uploads; Docker gắn volume vào /app/uploads.
  UPLOAD_DIR: z.string().trim().optional().default(''),
});
const result = schema.safeParse(process.env);
if (!result.success) throw new Error('Invalid configuration fields: '+result.error.issues.map(i=>i.path.join('.')).join(', '));

// Cookie production hoặc SameSite=None phải dùng Secure để chỉ gửi qua HTTPS.
if ((result.data.NODE_ENV === 'production' && result.data.REFRESH_COOKIE_SECURE === 'false')
  || (result.data.REFRESH_COOKIE_SAME_SITE === 'none'
    && !(result.data.REFRESH_COOKIE_SECURE === 'true' || result.data.NODE_ENV === 'production'))) {
  throw new Error('Refresh cookies require Secure in production and with SameSite=None.');
}
// Khóa ký access token (JWT HS256) và HMAC mã OTP: production bắt buộc tự đặt.
// Thiếu ở dev/test thì sinh khóa ngẫu nhiên theo tiến trình (không dùng khóa cố định công khai trong repo);
// restart làm access token cũ mất hiệu lực, FE gọi /auth/refresh để nhận token mới.
if (!result.data.JWT_SECRET) {
  if (result.data.NODE_ENV === 'production') throw new Error('JWT_SECRET is required in production.');
  result.data.JWT_SECRET = randomBytes(48).toString('base64url');
}
if (result.data.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters.');
// Docker có thể truyền mật khẩu riêng, tránh lỗi ký tự đặc biệt trong URL Redis.
if (result.data.REDIS_PASSWORD) {
  const url = new URL(result.data.REDIS_URL);
  url.password = result.data.REDIS_PASSWORD;
  result.data.REDIS_URL = url.toString();
}
result.data.UPLOAD_DIR = result.data.UPLOAD_DIR
  ? path.resolve(result.data.UPLOAD_DIR)
  : fileURLToPath(new URL('../../uploads', import.meta.url));
result.data.LOG_PRETTY = result.data.LOG_PRETTY === undefined
  ? result.data.NODE_ENV === 'development'
  : result.data.LOG_PRETTY === 'true';
export const env = Object.freeze(result.data);
