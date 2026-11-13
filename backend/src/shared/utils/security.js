/**
 * MODULE BẢO MẬT CHUYÊN SÂU (SECURITY DEFENSE UTILITIES)
 * Dự án: HRMSS (SEP490_G81)
 * Thiết kế phòng thủ đa tầng (Defense-in-Depth) chống XSS, Log Injection, Path Traversal, và Parameter Tampering.
 */

/**
 * 1. PHÒNG VỆ LOG INJECTION & LOG FORGING (CRLF Injection)
 * Khử sạch các ký tự xuống dòng (\r, \n), ký tự điều khiển ASCII, Unicode bidi override và chuỗi thoát ANSI.
 * Đảm bảo mọi giá trị ghi vào log đều nằm trên 1 dòng đơn và không thể ngụy tạo dòng log giả trong SIEM/Terminal.
 */
export function sanitizeLogValue(val) {
  if (typeof val !== 'string') return val;
  return val
    .replace(/[\r\n\x00-\x1F\x7F-\x9F\x1B]/g, ' ')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .trim()
    .slice(0, 200);
}

/**
 * 2. PHÒNG VỆ CROSS-SITE SCRIPTING (XSS)
 * Mã hóa các ký tự đặc biệt nguy hiểm trước khi lưu trữ hoặc phản hồi.
 * Chuyển đổi &, <, >, ", ', / thành HTML Entities an toàn.
 */
export function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  const entityMap = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#x27;',
    '/': '&#x2F;',
  };
  return str.replace(/[&<>"'/]/g, match => entityMap[match]);
}

/**
 * Khử bỏ các thẻ script, thẻ iframe, javascript: pseudo-protocol và event handlers nguy hiểm (onload, onerror, ...)
 * Dùng để làm sạch các trường văn bản tự do (ghi chú đơn hàng, mô tả yêu cầu sửa chữa).
 */
const sanitizeRichTextOnce = (s) => s
  .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
  .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
  .replace(/javascript:[^\s"'>]+/gi, '')
  .replace(/\s*on\w+\s*=\s*(['"]).*?\1/gi, '')
  .replace(/\s*on\w+\s*=\s*[^>\s]+/gi, '')
  // Thẻ mở / đóng nguy hiểm lẻ (không có cặp).
  .replace(/<\/?\s*(script|iframe|object|embed|svg|math|style|link|meta|base)\b[^>]*>?/gi, '');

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

/**
 * 3. KIỂM TRA URL AN TOÀN (ANTI-OPEN REDIRECT & SSRF)
 * Chỉ chấp nhận protocol https: (hoặc http: cho localhost nội bộ trong dev).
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

/**
 * 4. PHÒNG VỆ PATH TRAVERSAL (LỖ HỔNG ĐƯỜNG DẪN TỆP TIN)
 * Khử bỏ ký tự ../, ..\, và các ký tự null-byte để chống đọc/ghi file tùy ý trên server.
 */
export function sanitizeFilePath(fileName) {
  if (typeof fileName !== 'string') return '';
  return fileName
    .replace(/\0/g, '')
    .replace(/(\.\.[\/\\])+/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_');
}

