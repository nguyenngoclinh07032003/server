import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { resolveImageUrl } from '../../shared/utils/media-url.js';

// Một chuyên môn đã gán: liên kết technician_specialty kèm tên và trạng thái hiện tại của danh mục.
export function toSpecialty(row) {
  return {
    technician_id: toId(row.technician_id),
    category_id: toId(row.category_id),
    category_name: row.category.category_name,
    category_is_active: row.category.is_active,
    maintained_by: toId(row.maintained_by),
    created_at: toIsoTimestamp(row.created_at),
    updated_at: toIsoTimestamp(row.updated_at),
  };
}

// Thợ phù hợp một dịch vụ: hồ sơ có thể chưa có nên các trường hồ sơ trả null.
export function toServiceTechnicians(service, rows) {
  return {
    service_id: toId(service.service_id),
    category_id: toId(service.category_id),
    category_name: service.category.category_name,
    technicians: rows.map((row) => ({
      user_id: toId(row.user_id),
      username: row.username,
      full_name: row.profile?.full_name ?? null,
      phone: row.profile?.phone ?? null,
      work_area: row.profile?.work_area ?? null,
      avatar_url: resolveImageUrl(row.profile?.ava_storage_reference),
    })),
  };
}

// Kết quả API chuyên môn: ID thợ + danh sách chuyên môn đã gán.
export function toTechnicianSpecialties(technicianId, rows) {
  return { technician_id: toId(technicianId), specialties: rows.map(toSpecialty) };
}
