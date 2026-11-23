// toId, toIsoTimestamp: chuẩn hóa BIGINT và mốc thời gian ISO UTC trả ra JSON.
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';

// Một dòng bảng quản trị danh mục: mô tả và created_at chỉ có ở API chi tiết.
export function toCategoryListItem(row) {
  return {
    category_id: toId(row.category_id),
    category_name: row.category_name,
    type_icon: row.type_icon ?? null,
    icon: row.icon ?? null,
    color_icon: row.color_icon ?? null,
    is_active: row.is_active,
    updated_at: toIsoTimestamp(row.updated_at),
  };
}

// Chi tiết danh mục (cũng dùng làm kết quả tạo/sửa/bật tắt).
export function toCategory(row) {
  return {
    category_id: toId(row.category_id),
    category_name: row.category_name,
    description: row.description ?? null,
    type_icon: row.type_icon ?? null,
    icon: row.icon ?? null,
    color_icon: row.color_icon ?? null,
    is_active: row.is_active,
    created_at: toIsoTimestamp(row.created_at),
    updated_at: toIsoTimestamp(row.updated_at),
  };
}

// Một dịch vụ trong màn chi tiết danh mục; giá DECIMAL trả dạng chuỗi để không sai số.
export function toCategoryService(row) {
  return {
    service_id: toId(row.service_id),
    service_name: row.service_name,
    base_price: String(row.base_price),
    is_active: row.is_active,
  };
}

// Chi tiết danh mục kèm danh sách dịch vụ thuộc danh mục (chỉ API GET /:id).
export function toCategoryDetail(row, services) {
  return { ...toCategory(row), services: services.map(toCategoryService) };
}
