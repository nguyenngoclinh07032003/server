// DB lưu TIMESTAMP không múi giờ theo UTC; trả về ISO 8601 có hậu tố Z.
function toIsoTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).replace(' ', 'T');
  return new Date(/(Z|[+-]\d{2}(:?\d{2})?)$/.test(text) ? text : text + 'Z').toISOString();
}

// ID BIGINT trả dạng số khi nằm trong giới hạn an toàn, lớn hơn giữ chuỗi để không mất chính xác.
function toId(value) {
  const numericId = Number(value);
  return Number.isSafeInteger(numericId) ? numericId : String(value);
}

// Giữ các trường của API công khai trước đây; không trả thời gian tạo/cập nhật.
export function toPublicService(row) {
  return {
    service_id: toId(row.service_id),
    category_id: toId(row.category_id),
    service_name: row.service_name,
    description: row.description ?? null,
    base_price: String(row.base_price),
    is_active: row.is_active,
    category_name: row.category.category_name,
    category_description: row.category.description ?? null,
  };
}

// Giá DECIMAL trả dạng chuỗi để không sai số.
export function toAdminService(row) {
  if (!row) return null;
  return {
    service_id: toId(row.service_id),
    category_id: toId(row.category_id),
    service_name: row.service_name,
    description: row.description ?? null,
    base_price: String(row.base_price),
    is_active: row.is_active,
    category: row.category
      ? {
        category_id: toId(row.category.category_id),
        category_name: row.category.category_name,
        is_active: row.category.is_active,
      }
      : null,
    created_at: toIsoTimestamp(row.created_at),
    updated_at: toIsoTimestamp(row.updated_at),
  };
}
