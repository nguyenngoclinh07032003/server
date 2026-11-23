import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../shared/utils/app-error.js';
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
  const sortKeys = (obj) => Object.keys(obj).sort().reduce((acc, k) => { acc[k] = obj[k]; return acc; }, {});
  const normalize = (value) => {
    if (value === null || value === undefined || value === 'null' || value === 'undefined') return '';
    if (Array.isArray(value)) {
      return JSON.stringify(value.map((item) => (item && typeof item === 'object' ? sortKeys(item) : item)));
    }
    if (typeof value === 'object') return JSON.stringify(sortKeys(value));
    return String(value);
  };
  return Object.keys(data)
    .filter((k) => data[k] !== undefined)
    .sort()
    .map((k) => `${k}=${normalize(data[k])}`)
    .join('&');
}

/** HMAC-SHA256 (hex) của object theo quy tắc payOS, khóa = checksum key của kênh thanh toán. */
export function signPayosData(data, checksumKey) {
  return createHmac('sha256', checksumKey).update(payosSigningString(data)).digest('hex');
}

/** Chữ ký khi tạo link: chỉ 5 trường amount, cancelUrl, description, orderCode, returnUrl theo alphabet. */
export function signPaymentRequest({ amount, cancelUrl, description, orderCode, returnUrl }, checksumKey) {
  const text = `amount=${amount}&cancelUrl=${cancelUrl}&description=${description}&orderCode=${orderCode}&returnUrl=${returnUrl}`;
  return createHmac('sha256', checksumKey).update(text).digest('hex');
}

/** So chữ ký webhook / response theo thời gian hằng (chống đoán dần từng ký tự). */
export function verifyPayosSignature(data, signature, checksumKey) {
  if (!checksumKey || !data || typeof data !== 'object' || Array.isArray(data) || typeof signature !== 'string') return false;
  const given = signature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = Buffer.from(signPayosData(data, checksumKey), 'hex');
  const actual = Buffer.from(given, 'hex');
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
  const configured = Boolean(clientId && apiKey && checksumKey);

  // Gọi API payOS kèm header xác thực, có timeout; trả JSON khi code "00".
  // Lưu ý: chưa cấu hình -> 503; mạng lỗi / payOS từ chối -> 502 (AppError).
  async function call(method, path, body) {
    if (!configured) throw new AppError(503, 'PAYOS_NOT_CONFIGURED', 'payOS is not configured (PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY).');
    let res;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: { 'x-client-id': clientId, 'x-api-key': apiKey, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      log.warn(`payOS ${method} ${path} unreachable`, { err: error });
      throw new AppError(502, 'PAYOS_UNAVAILABLE', 'The payment gateway is not reachable. Please try again.');
    }
    const json = await res.json().catch(() => null);
    // payOS trả code "00" khi thành công; mã khác (vd. orderCode trùng, sai tham số) -> lỗi cổng thanh toán.
    if (!res.ok || !json || json.code !== '00') {
      log.warn(`payOS ${method} ${path} failed`, { meta: { status: res.status, code: json?.code ?? null, desc: json?.desc ?? null } });
      throw new AppError(502, 'PAYOS_ERROR', 'The payment gateway rejected the request.');
    }
    return json;
  }

  return {
    configured,

    // POST /v2/payment-requests — tạo link thanh toán; payOS trả tài khoản nhận, nội dung CK, mã VietQR, checkoutUrl.
    async createPaymentLink({ orderCode, amount, description, returnUrl, cancelUrl, expiredAt }) {
      const body = { orderCode, amount, description, returnUrl, cancelUrl };
      if (expiredAt) body.expiredAt = expiredAt;
      body.signature = signPaymentRequest(body, checksumKey);
      const json = await call('POST', '/v2/payment-requests', body);
      // Dữ liệu trả về có chữ ký: không khớp -> không tin (có thể bị chèn giữa đường).
      if (!verifyPayosSignature(json.data, json.signature, checksumKey)) {
        log.warn('payOS create response signature mismatch', { meta: { orderCode } });
        throw new AppError(502, 'PAYOS_BAD_RESPONSE', 'The payment gateway response could not be verified.');
      }
      const data = json.data;
      if (Number(data.orderCode) !== Number(orderCode) || Number(data.amount) !== Number(amount)) {
        throw new AppError(502, 'PAYOS_BAD_RESPONSE', 'The payment gateway returned a different order or amount.');
      }
      return data;
    },

    // GET /v2/payment-requests/{id} — id là orderCode hoặc paymentLinkId.
    async getPaymentLink(id) {
      return (await call('GET', `/v2/payment-requests/${encodeURIComponent(id)}`)).data;
    },

    // POST /v2/payment-requests/{id}/cancel — hủy link chưa thanh toán.
    async cancelPaymentLink(id, cancellationReason) {
      const body = cancellationReason ? { cancellationReason: String(cancellationReason).slice(0, 255) } : {};
      return (await call('POST', `/v2/payment-requests/${encodeURIComponent(id)}/cancel`, body)).data;
    },

    // POST /confirm-webhook — đăng ký URL webhook của kênh thanh toán (cũng làm được trên my.payos.vn).
    async confirmWebhook(webhookUrl) {
      return (await call('POST', '/confirm-webhook', { webhookUrl })).data;
    },
  };
}
