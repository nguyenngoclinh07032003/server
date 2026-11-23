// createHash: hàm băm của Node (biến dữ liệu thành chuỗi "dấu vân tay" không đảo ngược được), dùng để ký tham số.
import { createHash } from 'node:crypto';
// Lớp lỗi chuẩn để báo lỗi upload (503, 502) theo mẫu chung.
import { AppError } from './app-error.js';

// Kết nối Cloudinary bằng REST API + fetch của Node 20 (không dùng SDK).
// Ảnh lưu ở chế độ "authenticated": không có URL công khai, chỉ xem được bằng URL có chữ ký do backend cấp.

// Chữ ký tham số upload: sắp xếp tên tham số, nối "k=v" bằng "&", nối API secret rồi SHA-1 (hex).
// Cloudinary tính lại chữ ký này để chắc request đúng là do backend (người giữ API secret) gửi.
export function signParams(params, apiSecret) {
  // toSign: chuỗi cần ký, dạng "folder=...&timestamp=...&type=...".
  const toSign = Object.keys(params)
    // Bỏ tham số rỗng (undefined/null/''), vì Cloudinary không tính chúng vào chữ ký.
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    // Sắp xếp tên tham số theo bảng chữ cái (quy định của Cloudinary).
    .sort()
    // Đổi mỗi tham số thành "tên=giá trị".
    .map((k) => `${k}=${params[k]}`)
    // Nối lại bằng dấu "&".
    .join('&');
  // Băm SHA-1 của (chuỗi + secret), trả dạng hex: đây là chữ ký gửi kèm form.
  return createHash('sha1').update(toSign + apiSecret).digest('hex');
}

// URL giao ảnh có chữ ký: s--<8 ký tự đầu base64url(SHA-1("<public_id>.<format>" + secret))>--
// Dùng để app xem được ảnh ở chế độ "authenticated" mà không lộ API secret.
export function signedDeliveryUrl({ cloudName, apiSecret, publicId, format, version, type = 'authenticated' }) {
  // source: tên file ảnh trên Cloudinary, vd. "hrmss/requests/abc.jpg".
  const source = `${publicId}.${format}`;
  // signature: băm SHA-1 dạng base64, lấy 8 ký tự đầu,
  const signature = createHash('sha1').update(source + apiSecret).digest('base64')
    // rồi đổi "/" -> "_" và "+" -> "-" cho an toàn khi đặt trong URL.
    .slice(0, 8).replace(/\//g, '_').replace(/\+/g, '-');
  // encoded: mã hóa từng đoạn đường dẫn (giữ dấu "/") để ký tự đặc biệt không làm hỏng URL.
  const encoded = source.split('/').map(encodeURIComponent).join('/');
  // Ghép URL xem ảnh hoàn chỉnh trả cho app.
  return `https://res.cloudinary.com/${cloudName}/image/${type}/s--${signature}--/v${version}/${encoded}`;
}

// storage_reference lưu trong bảng attachment: "cloudinary:v<version>/<public_id>.<format>"
// REF_PATTERN: regex (mẫu kiểm tra chuỗi) tách version, public_id, format từ storage_reference.
const REF_PATTERN = /^cloudinary:v(\d+)\/([A-Za-z0-9_\-/]+)\.([a-z0-9]+)$/;
// toStorageReference: ghép kết quả upload thành chuỗi để lưu vào cột storage_reference.
export const toStorageReference = ({ version, public_id: publicId, format }) => `cloudinary:v${version}/${publicId}.${format}`;
// parseStorageReference: đọc ngược chuỗi storage_reference ra { version, publicId, format }.
export function parseStorageReference(ref) {
  // m: kết quả so khớp regex; String(ref || '') để giá trị null/undefined không gây lỗi.
  const m = REF_PATTERN.exec(String(ref || ''));
  // Khớp thì trả 3 phần đã tách; không khớp (không phải ảnh Cloudinary) thì trả null.
  return m ? { version: m[1], publicId: m[2], format: m[3] } : null;
}

// Tạo đối tượng làm việc với Cloudinary (upload, xóa, lấy URL xem ảnh).
// Các tham số lấy từ cấu hình .env; fetchImpl/now cho phép test thay bằng bản giả.
export function createCloudinaryStorage({
  // Tên tài khoản cloud trên Cloudinary.
  cloudName,
  // Khóa API công khai (gửi kèm form).
  apiKey,
  // Khóa bí mật dùng để ký; không bao giờ gửi ra ngoài.
  apiSecret,
  // Hàm gửi HTTP; mặc định là fetch có sẵn của Node 20.
  fetchImpl = globalThis.fetch,
  // Thời gian chờ tối đa mỗi lần gọi Cloudinary: 20 giây.
  timeoutMs = 20000,
  // Hàm lấy thời điểm hiện tại (mili giây), dùng làm timestamp khi ký.
  now = () => Date.now(),
} = {}) {
  // configured: true khi có đủ 3 thông tin kết nối.
  const configured = Boolean(cloudName && apiKey && apiSecret);
  // ensureConfigured: gọi trước mỗi thao tác; thiếu cấu hình thì báo 503 thay vì gọi Cloudinary rồi lỗi khó hiểu.
  const ensureConfigured = () => {
    if (!configured) throw new AppError(503, 'UPLOAD_NOT_CONFIGURED', 'Image upload is not configured.');
  };

  // Form có chữ ký cho API upload / destroy của Cloudinary.
  const signedForm = (params) => {
    // form: dữ liệu dạng multipart gửi lên Cloudinary.
    const form = new FormData();
    // Thêm từng tham số (đổi sang chuỗi) vào form.
    for (const [k, v] of Object.entries(params)) form.append(k, String(v));
    // Thêm khóa API công khai.
    form.append('api_key', apiKey);
    // Thêm chữ ký tính từ các tham số + secret.
    form.append('signature', signParams(params, apiSecret));
    // Trả form để gửi đi.
    return form;
  };
  // endpoint: đường dẫn API Cloudinary cho thao tác `action` ('upload' hoặc 'destroy').
  const endpoint = (action) => `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/${action}`;

  // Trả về các hàm mà uploads.service dùng.
  return {
    // configured: cho nơi gọi biết Cloudinary đã được cấu hình chưa.
    configured,

    // Tải ảnh lên thư mục chỉ định; trả { public_id, version, format, bytes }.
    async uploadImage({ buffer, mimeType, folder }) {
      // Chưa cấu hình -> 503.
      ensureConfigured();
      // form: tham số đã ký; timestamp tính bằng giây; type 'authenticated' = ảnh không công khai.
      const form = signedForm({ folder, timestamp: Math.floor(now() / 1000), type: 'authenticated' });
      // Gắn nội dung ảnh (buffer trong bộ nhớ) vào form dưới tên 'file'.
      form.append('file', new Blob([buffer], { type: mimeType }), 'upload');

      // response: phản hồi HTTP từ Cloudinary.
      let response;
      // Thử gửi; lỗi mạng hoặc quá thời gian thì nhảy xuống catch.
      try {
        // Gửi POST lên Cloudinary; AbortSignal.timeout tự hủy nếu quá timeoutMs.
        response = await fetchImpl(endpoint('upload'), { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
      } catch {
        // Không kết nối được -> 502 (lỗi máy chủ trung gian), app báo người dùng thử lại.
        throw new AppError(502, 'UPLOAD_PROVIDER_ERROR', 'Could not connect to the image storage server. Please try again.');
      }
      // body: nội dung JSON Cloudinary trả về; đọc lỗi thì coi là null.
      const body = await response.json().catch(() => null);
      // HTTP không thành công hoặc không có public_id -> coi là bị từ chối.
      if (!response.ok || !body?.public_id) {
        // Không trả chi tiết từ nhà cung cấp ra client.
        throw new AppError(502, 'UPLOAD_PROVIDER_ERROR', 'The image storage server rejected the file. Please try again.');
      }
      // Chỉ trả 4 trường cần dùng để lưu DB và dựng URL xem ảnh.
      return { public_id: body.public_id, version: body.version, format: body.format, bytes: body.bytes };
    },

    // Xóa ảnh (dọn file khi lưu DB lỗi / vượt giới hạn, hoặc khi người dùng xóa ảnh). Lỗi thì ném, nơi gọi ghi log.
    // "not found" coi như đã xóa.
    async destroyImage(publicId) {
      // Chưa cấu hình -> 503.
      ensureConfigured();
      // form: tham số đã ký; invalidate 'true' = xóa luôn bản đang lưu cache trên CDN.
      const form = signedForm({ public_id: publicId, timestamp: Math.floor(now() / 1000), type: 'authenticated', invalidate: 'true' });
      // Gửi yêu cầu xóa, có giới hạn thời gian chờ.
      const response = await fetchImpl(endpoint('destroy'), { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
      // body: JSON trả về (vd. { result: 'ok' }); đọc lỗi thì null.
      const body = await response.json().catch(() => null);
      // Không phải 'ok' hoặc 'not found' -> xóa thất bại, ném lỗi để nơi gọi ghi log.
      if (!response.ok || !['ok', 'not found'].includes(body?.result)) {
        throw new Error(`Cloudinary destroy failed with HTTP ${response.status}`);
      }
    },

    // URL xem ảnh từ storage_reference; null nếu tham chiếu không phải Cloudinary hoặc chưa cấu hình.
    deliveryUrl(storageReference) {
      // ref: { version, publicId, format } tách từ chuỗi lưu trong DB.
      const ref = parseStorageReference(storageReference);
      // Không đọc được hoặc chưa cấu hình -> không có URL.
      if (!ref || !configured) return null;
      // Tạo URL có chữ ký để app tải ảnh.
      return signedDeliveryUrl({ cloudName, apiSecret, ...ref });
    },
  };
}
