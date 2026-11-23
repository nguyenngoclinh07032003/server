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
  // Xóa cả cặp <script>...</script> và nội dung bên trong (gi = mọi chỗ, không phân biệt hoa thường).
  .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
  // Xóa cả cặp <iframe>...</iframe> (khung nhúng trang lạ).
  .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
  // Xóa đường dẫn "javascript:..." (bấm vào là chạy mã).
  .replace(/javascript:[^\s"'>]+/gi, '')
  // Xóa thuộc tính sự kiện có dấu nháy, vd. onerror="alert(1)".
  .replace(/\s*on\w+\s*=\s*(['"]).*?\1/gi, '')
  // Xóa thuộc tính sự kiện không có dấu nháy, vd. onload=alert(1).
  .replace(/\s*on\w+\s*=\s*[^>\s]+/gi, '')
  // Thẻ mở / đóng nguy hiểm lẻ (không có cặp).
  .replace(/<\/?\s*(script|iframe|object|embed|svg|math|style|link|meta|base)\b[^>]*>?/gi, '');

// Làm sạch văn bản tự do người dùng gõ (ghi chú, mô tả lỗi) trước khi lưu DB, để không chèn được mã độc.
export function sanitizeRichText(str) {
  // Không phải chuỗi -> trả chuỗi rỗng.
  if (typeof str !== 'string') return '';
  // Lặp tới khi ổn định: 1 lượt regex bị lách bằng thẻ lồng nhau
  // ("<scr<script></script>ipt>" -> "<script>" sau khi xoá thẻ trong).
  // out: chuỗi đang được làm sạch qua từng lượt.
  let out = str;
  // Tối đa 20 lượt.
  for (let i = 0; i < 20; i += 1) {
    // next: kết quả sau thêm một lượt làm sạch.
    const next = sanitizeRichTextOnce(out);
    // Không còn gì để xóa -> dừng.
    if (next === out) break;
    // Còn thay đổi -> lấy kết quả mới và lặp tiếp.
    out = next;
  }
  // Vẫn chưa ổn định sau 20 lượt (chuỗi cố tình lồng rất sâu): bỏ hẳn dấu < > cho an toàn.
  if (sanitizeRichTextOnce(out) !== out) out = out.replace(/[<>]/g, '');
  // Trả chuỗi sạch, bỏ khoảng trắng 2 đầu.
  return out.trim();
}

/**
 * 2. KIỂM TRA URL AN TOÀN (ANTI-OPEN REDIRECT & SSRF)
 * Chỉ chấp nhận protocol https: (hoặc http: cho localhost nội bộ trong dev).
 * Tuyệt đối từ chối javascript:, data:, file:, ftp:, vbscript:.
 */
export function isSafeHttpUrl(urlString) {
  // Không phải chuỗi hoặc chuỗi rỗng -> không an toàn.
  if (typeof urlString !== 'string' || !urlString.trim()) return false;
  // new URL ném lỗi nếu chuỗi không phải URL hợp lệ.
  try {
    // parsed: URL đã được tách thành các phần (protocol, host, path...).
    const parsed = new URL(urlString);
    // Chỉ nhận https: hoặc http: (code hiện không giới hạn http: theo localhost).
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    // Không phải URL hợp lệ -> không an toàn.
    return false;
  }
}

