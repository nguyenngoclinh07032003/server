// DB lưu TIMESTAMP không múi giờ theo UTC; trả về ISO 8601 có hậu tố Z.
// Mục đích: app nhận một dạng thời gian thống nhất (vd. "2026-11-23T03:00:00.000Z") và tự đổi sang giờ máy.
export function toIsoTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).replace(' ', 'T');
  return new Date(/(Z|[+-]\d{2}(:?\d{2})?)$/.test(text) ? text : text + 'Z').toISOString();
}

// Ngày giờ -> chuỗi ISO; giá trị rỗng -> null. Khác toIsoTimestamp: chuỗi không có múi giờ được hiểu theo giờ máy
// (như new Date), giữ đúng hành vi của các mapper cũ.
export const isoOrNull = (value) => (value ? new Date(value).toISOString() : null);

// ID BIGINT trả dạng số khi nằm trong giới hạn an toàn, lớn hơn giữ chuỗi để không mất chính xác.
// Không có giá trị (null / undefined) -> null (trước đây ra 0 / "undefined", làm web hiện "Đơn gốc: #0").
export function toId(value) {
  if (value == null) return null;
  const numericId = Number(value);
  return Number.isSafeInteger(numericId) ? numericId : String(value);
}
