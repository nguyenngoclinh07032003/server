// Hàm mã hóa có sẵn của Node: createHmac tạo chữ ký HMAC-SHA256; timingSafeEqual so 2 chữ ký trong thời gian cố định.
import { createHmac, timingSafeEqual } from 'node:crypto';
// AppError: lỗi có mã HTTP + mã lỗi rõ ràng (vd. 502 PAYOS_UNAVAILABLE) để trả về app.
import { AppError } from '../../shared/utils/app-error.js';
// logger: ghi log có cấu trúc của backend.
import { logger } from '../../shared/utils/logger.js';

// Logger con gắn nhãn "PayOS" để lọc riêng log khi gọi cổng thanh toán.
const log = logger.child('PayOS');

// Cổng payOS (payos.vn/docs/api). Xác thực request bằng header x-client-id + x-api-key.
// Địa chỉ API payOS mặc định (export để chỗ khác dùng chung); đổi được qua tham số baseUrl.
export const PAYOS_DEFAULT_API_URL = 'https://api-merchant.payos.vn';
// Chờ payOS tối đa 10 giây (10000 ms); quá thì hủy request để API của mình không bị treo.
const TIMEOUT_MS = 10000;

/**
 * Chuỗi ký của payOS cho một object phẳng (payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature):
 * sắp key theo alphabet, nối "key=value" bằng "&"; null/undefined/"null"/"undefined" -> chuỗi rỗng;
 * mảng -> JSON (object trong mảng sắp key); không URL-encode.
 */
// data: object cần ký (vd. phần "data" của webhook). Trả về chuỗi "a=1&b=2..." để đưa vào HMAC.
export function payosSigningString(data) {
  // sortKeys: tạo bản sao object với các key xếp theo bảng chữ cái (payOS ký theo đúng thứ tự này).
  const sortKeys = (obj) => Object.keys(obj).sort().reduce((acc, k) => { acc[k] = obj[k]; return acc; }, {});
  // normalize: đổi một giá trị thành chuỗi theo quy tắc payOS trước khi ghép vào chuỗi ký.
  const normalize = (value) => {
    // Giá trị rỗng (null / undefined, kể cả chữ "null" / "undefined") -> chuỗi rỗng.
    if (value === null || value === undefined || value === 'null' || value === 'undefined') return '';
    // Mảng -> chuỗi JSON; phần tử nào là object thì xếp key trước cho khớp cách payOS ký.
    if (Array.isArray(value)) {
      return JSON.stringify(value.map((item) => (item && typeof item === 'object' ? sortKeys(item) : item)));
    }
    // Object lồng bên trong -> chuỗi JSON đã xếp key.
    if (typeof value === 'object') return JSON.stringify(sortKeys(value));
    // Số, chữ, true/false -> chuỗi bình thường.
    return String(value);
  };
  // Lấy danh sách key của data để ghép thành chuỗi ký.
  return Object.keys(data)
    // Bỏ key có giá trị undefined (không có mặt trong dữ liệu payOS gửi).
    .filter((k) => data[k] !== undefined)
    // Xếp key theo bảng chữ cái.
    .sort()
    // Mỗi key thành một cặp "key=giá trị đã chuẩn hóa".
    .map((k) => `${k}=${normalize(data[k])}`)
    // Nối các cặp bằng dấu "&" -> chuỗi ký hoàn chỉnh.
    .join('&');
}

/** HMAC-SHA256 (hex) của object theo quy tắc payOS, khóa = checksum key của kênh thanh toán. */
export function signPayosData(data, checksumKey) {
  // Tạo HMAC-SHA256 bằng khóa checksum, đưa chuỗi ký vào, xuất ra chuỗi hex 64 ký tự (= chữ ký).
  return createHmac('sha256', checksumKey).update(payosSigningString(data)).digest('hex');
}

/** Chữ ký khi tạo link: chỉ 5 trường amount, cancelUrl, description, orderCode, returnUrl theo alphabet. */
export function signPaymentRequest({ amount, cancelUrl, description, orderCode, returnUrl }, checksumKey) {
  // text: chuỗi ký ghép cứng đúng 5 trường, đúng thứ tự payOS yêu cầu khi tạo link.
  const text = `amount=${amount}&cancelUrl=${cancelUrl}&description=${description}&orderCode=${orderCode}&returnUrl=${returnUrl}`;
  // Ký bằng HMAC-SHA256 + khóa checksum; payOS tự tính lại và so, sai thì từ chối tạo link.
  return createHmac('sha256', checksumKey).update(text).digest('hex');
}

/** So chữ ký webhook / response theo thời gian hằng (chống đoán dần từng ký tự). */
export function verifyPayosSignature(data, signature, checksumKey) {
  // Thiếu khóa, data không phải object thường hoặc chữ ký không phải chuỗi -> coi như sai chữ ký.
  if (!checksumKey || !data || typeof data !== 'object' || Array.isArray(data) || typeof signature !== 'string') return false;
  // given: chữ ký nhận được, bỏ khoảng trắng hai đầu và đổi về chữ thường để so cho chuẩn.
  const given = signature.trim().toLowerCase();
  // Chữ ký hợp lệ phải đúng 64 ký tự hex (0-9, a-f); khác dạng này -> sai ngay, khỏi tính.
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  // expected: chữ ký mình tự tính lại từ data bằng khóa bí mật, đổi sang dạng byte (Buffer) để so.
  const expected = Buffer.from(signPayosData(data, checksumKey), 'hex');
  // actual: chữ ký nhận được, cũng đổi sang byte.
  const actual = Buffer.from(given, 'hex');
  // Đúng khi cùng độ dài và từng byte bằng nhau; timingSafeEqual so hết mọi byte nên không đoán dần được qua thời gian phản hồi.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Client gọi API payOS. Chỉ dùng phía server; khóa lấy từ biến môi trường (PAYOS_*), không bao giờ trả ra client.
 * fetchImpl để test thay bằng hàm giả (không gọi mạng thật).
 */
// Tham số: clientId / apiKey / checksumKey (3 khóa payOS), baseUrl (địa chỉ API), fetchImpl (hàm gọi HTTP),
// timeoutMs (thời gian chờ tối đa mỗi lần gọi).
export function createPayosClient({ clientId, apiKey, checksumKey, baseUrl = PAYOS_DEFAULT_API_URL, fetchImpl = fetch,
  timeoutMs = TIMEOUT_MS } = {}) {
  // configured: true khi đủ cả 3 khóa; thiếu khóa nào thì mọi lệnh gọi payOS báo 503 PAYOS_NOT_CONFIGURED.
  const configured = Boolean(clientId && apiKey && checksumKey);

  // call: hàm gọi API payOS dùng chung (gắn header xác thực, giới hạn thời gian chờ, kiểm mã kết quả).
  // method: GET / POST; path: đường dẫn API payOS; body: dữ liệu gửi đi (không có với GET).
  async function call(method, path, body) {
    // Chưa cấu hình đủ khóa -> báo 503, không gọi mạng.
    if (!configured) throw new AppError(503, 'PAYOS_NOT_CONFIGURED', 'payOS is not configured (PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY).');
    // res: phản hồi HTTP từ payOS (được gán trong try bên dưới).
    let res;
    // Gọi mạng có thể lỗi (mất mạng, quá thời gian) nên bọc try/catch.
    try {
      // Gửi request tới payOS: URL đầy đủ = baseUrl + path.
      res = await fetchImpl(`${baseUrl}${path}`, {
        // Phương thức HTTP (GET / POST).
        method,
        // Header xác thực với payOS: x-client-id + x-api-key; nội dung gửi dạng JSON.
        headers: { 'x-client-id': clientId, 'x-api-key': apiKey, 'Content-Type': 'application/json' },
        // Có body thì đổi sang chuỗi JSON; không có (GET) thì để trống.
        body: body === undefined ? undefined : JSON.stringify(body),
        // Tự hủy request nếu payOS không trả lời trong timeoutMs.
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      // Không kết nối được payOS: ghi cảnh báo (chỉ method + path, không ghi khóa).
      log.warn(`payOS ${method} ${path} unreachable`, { err: error });
      // Báo 502 (cổng thanh toán không tới được) để app hiện "thử lại sau".
      throw new AppError(502, 'PAYOS_UNAVAILABLE', 'The payment gateway is not reachable. Please try again.');
    }
    // Đọc phản hồi JSON; payOS trả nội dung không phải JSON thì .catch đổi thành null thay vì làm sập.
    const json = await res.json().catch(() => null);
    // payOS trả code "00" khi thành công; mã khác (vd. orderCode trùng, sai tham số) -> lỗi cổng thanh toán.
    if (!res.ok || !json || json.code !== '00') {
      // Ghi log mã HTTP + mã lỗi + mô tả payOS trả về để tra soát.
      log.warn(`payOS ${method} ${path} failed`, { meta: { status: res.status, code: json?.code ?? null, desc: json?.desc ?? null } });
      // Báo 502 PAYOS_ERROR cho nơi gọi (không lộ chi tiết lỗi của payOS ra app).
      throw new AppError(502, 'PAYOS_ERROR', 'The payment gateway rejected the request.');
    }
    // Thành công: trả nguyên JSON { code, desc, data, signature } để hàm gọi xử lý tiếp.
    return json;
  }

  // Các hàm của client payOS mà billing.service dùng.
  return {
    // configured: cho service biết payOS đã cấu hình chưa (chưa thì báo 503 / bỏ qua quét định kỳ).
    configured,

    // POST /v2/payment-requests — tạo link thanh toán; payOS trả tài khoản nhận, nội dung CK, mã VietQR, checkoutUrl.
    async createPaymentLink({ orderCode, amount, description, returnUrl, cancelUrl, expiredAt }) {
      // body: 5 trường bắt buộc: mã đơn payOS (orderCode), số tiền, nội dung CK, URL quay về khi trả xong / khi hủy.
      const body = { orderCode, amount, description, returnUrl, cancelUrl };
      // Chỉ gửi expiredAt (thời điểm link hết hạn, tính bằng giây) khi có cấu hình hạn link.
      if (expiredAt) body.expiredAt = expiredAt;
      // Ký 5 trường bằng khóa checksum để payOS biết request do chính hệ thống mình tạo.
      body.signature = signPaymentRequest(body, checksumKey);
      // Gọi API tạo link; lỗi mạng / payOS từ chối sẽ ném AppError từ hàm call.
      const json = await call('POST', '/v2/payment-requests', body);
      // Dữ liệu trả về có chữ ký: không khớp -> không tin (có thể bị chèn giữa đường).
      if (!verifyPayosSignature(json.data, json.signature, checksumKey)) {
        // Ghi cảnh báo kèm orderCode để tra soát.
        log.warn('payOS create response signature mismatch', { meta: { orderCode } });
        // Báo 502: không dùng dữ liệu chưa xác thực để tạo QR cho khách.
        throw new AppError(502, 'PAYOS_BAD_RESPONSE', 'The payment gateway response could not be verified.');
      }
      // data: thông tin link payOS trả về (tài khoản nhận, nội dung CK, mã QR, checkoutUrl...).
      const data = json.data;
      // Phòng hờ: payOS trả sai mã đơn hoặc sai số tiền so với lúc gửi -> không dùng link này.
      if (Number(data.orderCode) !== Number(orderCode) || Number(data.amount) !== Number(amount)) {
        // Báo 502 để app không hiện mã QR có số tiền / mã đơn sai.
        throw new AppError(502, 'PAYOS_BAD_RESPONSE', 'The payment gateway returned a different order or amount.');
      }
      // Trả dữ liệu link cho billing.service lưu vào online_payment_transaction.provider_payload.
      return data;
    },

    // GET /v2/payment-requests/{id} — id là orderCode hoặc paymentLinkId.
    async getPaymentLink(id) {
      // Hỏi payOS thông tin link (trạng thái + các giao dịch đã nhận); encodeURIComponent giữ id an toàn trên URL.
      return (await call('GET', `/v2/payment-requests/${encodeURIComponent(id)}`)).data;
    },

    // POST /v2/payment-requests/{id}/cancel — hủy link chưa thanh toán.
    async cancelPaymentLink(id, cancellationReason) {
      // Có lý do hủy thì gửi kèm (cắt còn tối đa 255 ký tự); không có thì gửi body rỗng.
      const body = cancellationReason ? { cancellationReason: String(cancellationReason).slice(0, 255) } : {};
      // Gọi API hủy link rồi trả phần data payOS gửi lại.
      return (await call('POST', `/v2/payment-requests/${encodeURIComponent(id)}/cancel`, body)).data;
    },

    // POST /confirm-webhook — đăng ký URL webhook của kênh thanh toán (cũng làm được trên my.payos.vn).
    async confirmWebhook(webhookUrl) {
      // Gửi URL webhook cho payOS đăng ký, trả phần data payOS gửi lại.
      return (await call('POST', '/confirm-webhook', { webhookUrl })).data;
    },
  };
}
