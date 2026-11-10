import { createHmac, timingSafeEqual } from 'node:crypto';

// Kiểm chữ ký webhook SePay kiểu HMAC-SHA256 (developer.sepay.vn/vi/sepay-webhooks/xac-thuc):
//   X-SePay-Timestamp: giây Unix lúc ký
//   X-SePay-Signature: "sha256=" + hex(HMAC_SHA256(secret, `${timestamp}.${raw_body}`))
// Phải dùng đúng byte body gốc (không JSON.stringify lại). Lệch giờ quá 300 giây -> từ chối (chống phát lại).
export const SEPAY_TOLERANCE_SECONDS = 300;

export function signSepay(secret, timestamp, rawBody) {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

export function verifySepaySignature({ secret, rawBody, signature, timestamp, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (!secret || !rawBody || typeof signature !== 'string' || typeof timestamp !== 'string') return false;
  if (!/^\d{9,11}$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > SEPAY_TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(signSepay(secret, timestamp, rawBody));
  const given = Buffer.from(signature.trim());
  return given.length === expected.length && timingSafeEqual(given, expected);
}
