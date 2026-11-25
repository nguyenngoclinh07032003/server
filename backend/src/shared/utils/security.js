/**
 * MODULE BẢO MẬT CHUYÊN SÂU (SECURITY DEFENSE UTILITIES)
 * Dự án: HRMSS (SEP490_G81)
 * Thiết kế phòng thủ đa tầng (Defense-in-Depth) chống XSS và URL nguy hiểm.
 */

/**
 * 1. PHÒNG VỆ CROSS-SITE SCRIPTING (XSS)
 * Khử bỏ các thẻ script, thẻ iframe, javascript: pseudo-protocol và event handlers nguy hiểm (onload, onerror, ...)
 * Dùng để làm sạch các trường văn bản tự do (ghi chú đơn hàng, mô tả yêu cầu sửa chữa).
 */
// sanitizeRichTextOnce: chạy MỘT lượt các regex (mẫu kiểm tra chuỗi) xóa đoạn nguy hiểm khỏi chuỗi s.
const sanitizeRichTextOnce = (s) => s
  .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
  .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
  .replace(/javascript:[^\s"'>]+/gi, '')
  .replace(/\s*on\w+\s*=\s*(['"]).*?\1/gi, '')
  .replace(/\s*on\w+\s*=\s*[^>\s]+/gi, '')
  // Thẻ mở / đóng nguy hiểm lẻ (không có cặp).
  .replace(/<\/?\s*(script|iframe|object|embed|svg|math|style|link|meta|base)\b[^>]*>?/gi, '');

// Làm sạch văn bản tự do; không phải chuỗi -> ''. Kết quả đã trim.
export function sanitizeRichText(str) {
  if (typeof str !== 'string') return '';
  // Lặp tới khi ổn định: 1 lượt regex bị lách bằng thẻ lồng nhau
  // ("<scr<script></script>ipt>" -> "<script>" sau khi xoá thẻ trong).
  let out = str;
  for (let i = 0; i < 20; i += 1) {
    const next = sanitizeRichTextOnce(out);
    if (next === out) break;
    out = next;
  }
  // Vẫn chưa ổn định sau 20 lượt (chuỗi cố tình lồng rất sâu): bỏ hẳn dấu < > cho an toàn.
  if (sanitizeRichTextOnce(out) !== out) out = out.replace(/[<>]/g, '');
  return out.trim();
}

// Văn bản tùy chọn (ghi chú, lý do): rỗng / null / undefined -> null, có nội dung thì lọc như sanitizeRichText.
export const sanitizeOrNull = (value) => (value ? sanitizeRichText(value) : null);

/**
 * 2. KIỂM TRA URL AN TOÀN (ANTI-OPEN REDIRECT & SSRF)
 * Chỉ chấp nhận protocol https: hoặc http: (mọi host, kể cả ngoài localhost; không chặn IP nội bộ).
 * Tuyệt đối từ chối javascript:, data:, file:, ftp:, vbscript:.
 */
export function isSafeHttpUrl(urlString) {
  if (typeof urlString !== 'string' || !urlString.trim()) return false;
  try {
    const parsed = new URL(urlString);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

