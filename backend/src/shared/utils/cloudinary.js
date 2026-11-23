import { createHash } from 'node:crypto';
import { AppError } from './app-error.js';

// Kết nối Cloudinary bằng REST API + fetch của Node 20 (không dùng SDK).
// Ảnh lưu ở chế độ "authenticated": không có URL công khai, chỉ xem được bằng URL có chữ ký do backend cấp.

// Chữ ký tham số upload: sắp xếp tên tham số, nối "k=v" bằng "&", nối API secret rồi SHA-1 (hex).
// Cloudinary tính lại chữ ký này để chắc request đúng là do backend (người giữ API secret) gửi.
export function signParams(params, apiSecret) {
  const toSign = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return createHash('sha1').update(toSign + apiSecret).digest('hex');
}

// URL giao ảnh có chữ ký: s--<8 ký tự đầu base64url(SHA-1("<public_id>.<format>" + secret))>--
// Dùng để app xem được ảnh ở chế độ "authenticated" mà không lộ API secret.
export function signedDeliveryUrl({ cloudName, apiSecret, publicId, format, version, type = 'authenticated' }) {
  const source = `${publicId}.${format}`;
  const signature = createHash('sha1').update(source + apiSecret).digest('base64')
    .slice(0, 8).replace(/\//g, '_').replace(/\+/g, '-');
  const encoded = source.split('/').map(encodeURIComponent).join('/');
  return `https://res.cloudinary.com/${cloudName}/image/${type}/s--${signature}--/v${version}/${encoded}`;
}

// storage_reference lưu trong bảng attachment: "cloudinary:v<version>/<public_id>.<format>"
// REF_PATTERN: regex (mẫu kiểm tra chuỗi) tách version, public_id, format từ storage_reference.
const REF_PATTERN = /^cloudinary:v(\d+)\/([A-Za-z0-9_\-/]+)\.([a-z0-9]+)$/;
// Kết quả upload -> chuỗi storage_reference để lưu DB.
export const toStorageReference = ({ version, public_id: publicId, format }) => `cloudinary:v${version}/${publicId}.${format}`;
// Tách storage_reference thành { version, publicId, format }; sai định dạng -> null.
export function parseStorageReference(ref) {
  const m = REF_PATTERN.exec(String(ref || ''));
  return m ? { version: m[1], publicId: m[2], format: m[3] } : null;
}

// Tạo client Cloudinary; thiếu cloudName/apiKey/apiSecret thì upload/destroy ném 503, deliveryUrl trả null.
export function createCloudinaryStorage({
  cloudName,
  apiKey,
  apiSecret,
  fetchImpl = globalThis.fetch,
  timeoutMs = 20000,
  now = () => Date.now(),
} = {}) {
  const configured = Boolean(cloudName && apiKey && apiSecret);
  const ensureConfigured = () => {
    if (!configured) throw new AppError(503, 'UPLOAD_NOT_CONFIGURED', 'Image upload is not configured.');
  };

  // Form có chữ ký cho API upload / destroy của Cloudinary.
  const signedForm = (params) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(params)) form.append(k, String(v));
    form.append('api_key', apiKey);
    form.append('signature', signParams(params, apiSecret));
    return form;
  };
  const endpoint = (action) => `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/${action}`;

  return {
    configured,

    // Tải ảnh lên thư mục chỉ định; trả { public_id, version, format, bytes }.
    async uploadImage({ buffer, mimeType, folder }) {
      ensureConfigured();
      const form = signedForm({ folder, timestamp: Math.floor(now() / 1000), type: 'authenticated' });
      form.append('file', new Blob([buffer], { type: mimeType }), 'upload');

      let response;
      try {
        response = await fetchImpl(endpoint('upload'), { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
      } catch {
        throw new AppError(502, 'UPLOAD_PROVIDER_ERROR', 'Could not connect to the image storage server. Please try again.');
      }
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.public_id) {
        // Không trả chi tiết từ nhà cung cấp ra client.
        throw new AppError(502, 'UPLOAD_PROVIDER_ERROR', 'The image storage server rejected the file. Please try again.');
      }
      return { public_id: body.public_id, version: body.version, format: body.format, bytes: body.bytes };
    },

    // Xóa ảnh (dọn file khi lưu DB lỗi / vượt giới hạn, hoặc khi người dùng xóa ảnh). Lỗi thì ném, nơi gọi ghi log.
    // "not found" coi như đã xóa.
    async destroyImage(publicId) {
      ensureConfigured();
      const form = signedForm({ public_id: publicId, timestamp: Math.floor(now() / 1000), type: 'authenticated', invalidate: 'true' });
      const response = await fetchImpl(endpoint('destroy'), { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
      const body = await response.json().catch(() => null);
      if (!response.ok || !['ok', 'not found'].includes(body?.result)) {
        throw new Error(`Cloudinary destroy failed with HTTP ${response.status}`);
      }
    },

    // URL xem ảnh từ storage_reference; null nếu tham chiếu không phải Cloudinary hoặc chưa cấu hình.
    deliveryUrl(storageReference) {
      const ref = parseStorageReference(storageReference);
      if (!ref || !configured) return null;
      return signedDeliveryUrl({ cloudName, apiSecret, ...ref });
    },
  };
}
