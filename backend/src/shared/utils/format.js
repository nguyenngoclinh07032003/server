// DB lưu TIMESTAMP không múi giờ theo UTC; trả về ISO 8601 có hậu tố Z.
// Mục đích: app nhận một dạng thời gian thống nhất (vd. "2026-11-23T03:00:00.000Z") và tự đổi sang giờ máy.
export function toIsoTimestamp(value) {
  // Không có giá trị -> trả null (app hiểu là chưa có thời gian).
  if (value === null || value === undefined) return null;
  // Đã là đối tượng Date -> đổi thẳng sang chuỗi ISO.
  if (value instanceof Date) return value.toISOString();
  // text: chuỗi thời gian từ DB, đổi dấu cách giữa ngày và giờ thành "T" theo chuẩn ISO.
  const text = String(value).replace(' ', 'T');
  // Regex kiểm tra cuối chuỗi đã có múi giờ (Z hoặc +07:00...) chưa; chưa có thì thêm "Z" (coi là giờ UTC).
  return new Date(/(Z|[+-]\d{2}(:?\d{2})?)$/.test(text) ? text : text + 'Z').toISOString();
}

// ID BIGINT trả dạng số khi nằm trong giới hạn an toàn, lớn hơn giữ chuỗi để không mất chính xác.
export function toId(value) {
  // numericId: thử đổi id (DB có thể trả dạng chuỗi) sang số.
  const numericId = Number(value);
  // Số nguyên an toàn (không quá 2^53 - 1) -> trả số; quá lớn -> trả chuỗi để không bị làm tròn sai.
  return Number.isSafeInteger(numericId) ? numericId : String(value);
}
