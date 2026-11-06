// DB lưu TIMESTAMP không múi giờ theo UTC; trả về ISO 8601 có hậu tố Z.
export function toIsoTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).replace(' ', 'T');
  return new Date(/(Z|[+-]\d{2}(:?\d{2})?)$/.test(text) ? text : text + 'Z').toISOString();
}

// ID BIGINT trả dạng số khi nằm trong giới hạn an toàn, lớn hơn giữ chuỗi để không mất chính xác.
export function toId(value) {
  const numericId = Number(value);
  return Number.isSafeInteger(numericId) ? numericId : String(value);
}
