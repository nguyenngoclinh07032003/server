import { toId, toIsoTimestamp } from '../../shared/utils/format.js';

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

export function toTechnicianSpecialties(technicianId, rows) {
  return { technician_id: toId(technicianId), specialties: rows.map(toSpecialty) };
}
