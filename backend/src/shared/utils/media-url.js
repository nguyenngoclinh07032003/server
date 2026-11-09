// Quy ước đường dẫn ảnh, không phụ thuộc sharp/ổ đĩa nên mapper dùng được mà không nạp thư viện xử lý ảnh.

// Đường dẫn xem ảnh, phục vụ bởi express.static (Caddy chỉ chuyển /api/* vào backend).
export const MEDIA_PATH = '/api/v1/media';

// storage_key do server tự sinh: "<thư mục>/<uuid>.webp", chỉ chữ thường/số/"-" -> không thể thoát khỏi thư mục upload.
const STORAGE_KEY = /^[a-z0-9-]+(\/[a-z0-9-]+)*\/[0-9a-f-]{36}\.webp$/;

export const isStorageKey = (value) => typeof value === 'string' && STORAGE_KEY.test(value);

export const toMediaUrl = (storageKey) => `${MEDIA_PATH}/${storageKey}`;

// URL xem ảnh mà server trả cho client (FE có thể gửi lại nguyên giá trị này).
export const isMediaUrl = (value) => typeof value === 'string' && value.startsWith(`${MEDIA_PATH}/`);

// Cột ảnh có thể là storage_key do server lưu (đổi sang URL xem ảnh) hoặc link http(s) cũ (trả nguyên).
export const resolveImageUrl = (value) => (isStorageKey(value) ? toMediaUrl(value) : value || null);
