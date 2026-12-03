import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { toMediaUrl } from '../../shared/utils/media-url.js';

// Ảnh trong gallery dịch vụ; không trả storage_key nội bộ, chỉ URL xem ảnh.
export function toServiceImage(row) {
  return {
    image_id: toId(row.image_id),
    image_url: toMediaUrl(row.storage_key),
    is_primary: row.is_primary,
    sort_order: row.sort_order,
    width: row.width ?? null,
    height: row.height ?? null,
  };
}

// Một bước trong quy trình mẫu của dịch vụ (khách xem trước khi đặt).
export function toProcedureTemplateStep(row) {
  return {
    step_no: Number(row.step_no),
    title: row.title,
    items: row.items ?? [],
    require_photo: Boolean(row.require_photo),
    is_required: Boolean(row.is_required),
  };
}

// Dữ liệu thêm cho màn chi tiết: gallery, số lượt đặt và đánh giá (thang 1-5; chưa có đánh giá thì average = null).
export function toServiceDetailExtras(images, stats) {
  return {
    images: images.map(toServiceImage),
    booking_count: Number(stats?.booking_count ?? 0),
    rating: {
      average: stats?.rating_average == null ? null : Number(stats.rating_average),
      count: Number(stats?.rating_count ?? 0),
    },
  };
}

// Một thẻ dịch vụ trong danh sách công khai: mô tả dịch vụ/danh mục chỉ trả ở API chi tiết.
// primaryImageKey: storage_key ảnh đại diện (ảnh is_primary, chưa chọn thì ảnh đầu tiên); không có ảnh -> null.
export function toPublicServiceListItem(row, primaryImageKey = null) {
  return {
    primary_image_url: primaryImageKey ? toMediaUrl(primaryImageKey) : null,
    service_id: toId(row.service_id),
    category_id: toId(row.category_id),
    category_name: row.category.category_name,
    category_type_icon: row.category.type_icon ?? null,
    category_icon: row.category.icon ?? null,
    category_color_icon: row.category.color_icon ?? null,
    service_name: row.service_name,
    base_price: String(row.base_price),
    // null = dịch vụ không có bảo hành.
    warranty_days: row.warranty_days ?? null,
  };
}

// Chi tiết dịch vụ công khai; không trả thời gian tạo/cập nhật.
export function toPublicService(row) {
  return {
    service_id: toId(row.service_id),
    category_id: toId(row.category_id),
    service_name: row.service_name,
    description: row.description ?? null,
    base_price: String(row.base_price),
    // null = dịch vụ không có bảo hành.
    warranty_days: row.warranty_days ?? null,
    is_active: row.is_active,
    category_name: row.category.category_name,
    category_description: row.category.description ?? null,
    category_type_icon: row.category.type_icon ?? null,
    category_icon: row.category.icon ?? null,
    category_color_icon: row.category.color_icon ?? null,
  };
}

// Một dòng bảng quản trị dịch vụ: bỏ mô tả và created_at, các trường này có ở API chi tiết.
export function toAdminServiceListItem(row) {
  return {
    service_id: toId(row.service_id),
    service_name: row.service_name,
    base_price: String(row.base_price),
    warranty_days: row.warranty_days ?? null,
    is_active: row.is_active,
    category: {
      category_id: toId(row.category.category_id),
      category_name: row.category.category_name,
      is_active: row.category.is_active,
    },
    updated_at: toIsoTimestamp(row.updated_at),
  };
}

// Chi tiết dịch vụ cho ADMIN (cũng dùng làm kết quả tạo/sửa); giá DECIMAL trả dạng chuỗi để không sai số.
export function toAdminService(row) {
  if (!row) return null;
  return {
    service_id: toId(row.service_id),
    category_id: toId(row.category_id),
    service_name: row.service_name,
    description: row.description ?? null,
    base_price: String(row.base_price),
    warranty_days: row.warranty_days ?? null,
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
