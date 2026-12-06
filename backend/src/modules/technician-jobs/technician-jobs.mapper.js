import { STATUS_DISPLAY_MAP, toProcedure, sortById } from '../customer-requests/customer-requests.mapper.js';
import { toGeoPoint } from '../../shared/utils/geo.js';
import { tierNameOf } from '../../shared/constants/loyalty.js';
import { isoOrNull, toId } from '../../shared/utils/format.js';
import { isArrivalConfirmationPending } from './arrival-confirmation.policy.js';


// SĐT che giữa: 0912345678 -> 091****678. Chuỗi ngắn hơn 7 ký tự trả nguyên (không che).
export const maskPhone = (phone) => {
  const s = String(phone || '').trim();
  if (s.length < 7) return s;
  return `${s.slice(0, 3)}****${s.slice(-3)}`;
};

// Địa chỉ chỉ còn khu vực: bỏ phần đầu có số nhà / ngõ ("12 ngõ 34, Phường Láng, Hà Nội" -> "Phường Láng, Hà Nội").
// Lưu ý: địa chỉ chỉ có một phần mà chứa số thì trả cứng 'Hà Nội'.
export const areaOnlyAddress = (text) => {
  const parts = String(text || '').split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 1) return parts[0] && /\d/.test(parts[0]) ? 'Hà Nội' : (parts[0] || null);
  const rest = parts.filter((p, i) => !(i === 0 && /\d/.test(p)));
  return rest.join(', ');
};

// DTO cho app Thợ: chỉ trả thông tin cần để đến nhà khách và làm việc, không lộ dữ liệu nội bộ.
// Khi phân công không còn ACTIVE (ENDED/CANCELLED), che SĐT, địa chỉ (chỉ còn khu vực) và tọa độ nhà khách để chống rò rỉ PII.
// Dòng dịch vụ thuộc phần việc của thợ này: thợ phụ = danh mục được giao; thợ chính = mọi danh mục trừ phần
// đang giao cho thợ phụ (team_support_category_ids). Thiếu dữ liệu danh mục thì coi như của thợ chính.
function isOwnService(row, item) {
  const category = item.service?.category_id != null ? String(item.service.category_id) : null;
  if (row.assignment_role === 'SUPPORT') return category != null && (row.support_category_ids ?? []).map(String).includes(category);
  return category == null || !(row.team_support_category_ids ?? []).includes(category);
}

export function toTechnicianJob(row) {
  if (!row) return null;
  const visit = row.visit || {};
  const req = visit.request || {};
  const items = req.items || [];
  const isActiveJob = row.assignment_status === 'ACTIVE';

  return {
    assignment_id: toId(row.assignment_id),
    assignment_status: row.assignment_status,
    // Giữ tên trường API assigned_time cho App; cột DB là assigned_at (RP3).
    assigned_time: isoOrNull(row.assigned_at),
    started_at: isoOrNull(row.started_at),
    completed_at: isoOrNull(row.completed_at),
    notes: row.notes ?? null,
    assignment_source: row.assignment_source ?? null,
    // Đội thợ: LEAD = thợ chính (báo giá, thu tiền, hoàn thành); SUPPORT = thợ phụ, chỉ làm các danh mục trong support_category_ids.
    assignment_role: row.assignment_role ?? 'LEAD',
    support_category_ids: (row.support_category_ids ?? []).map(toId),
    // Hành trình: travel_started_at có giá trị và chưa arrived_at = app hiển thị "Đang đến".
    travel_started_at: isoOrNull(row.travel_started_at),
    arrived_at: isoOrNull(row.arrived_at),
    arrival_confirmation_requested_at: isArrivalConfirmationPending(row, visit.visit_status, req.request_status)
      ? isoOrNull(row.arrival_confirmation_requested_at) : null,
    arrival_method: row.arrived_at
      ? (row.arrival_confirmation_requested_at ? 'CUSTOMER_CONFIRMATION' : row.check_in_latitude != null ? 'GPS' : null)
      : null,
    check_in: row.arrived_at && row.check_in_latitude != null
      ? { latitude: Number(row.check_in_latitude), longitude: Number(row.check_in_longitude), accuracy: row.check_in_accuracy == null ? null : Number(row.check_in_accuracy) }
      : null,
    ended_at: isoOrNull(row.ended_at),
    end_reason: row.end_reason ?? null,
    visit: {
      visit_number: toId(visit.visit_number),
      visit_status: visit.visit_status,
      scheduled_start: isoOrNull(visit.scheduled_start),
      scheduled_end: isoOrNull(visit.scheduled_end),
      work_performed: visit.work_performed ?? null,
      testing_result: visit.testing_result ?? null,
      handover_result: visit.handover_result ?? null,
      safety_checklist: Array.isArray(visit.safety_checklist) ? visit.safety_checklist : [],
      customer_signature: visit.customer_signature ?? null,
      follow_up_reason: visit.follow_up_reason ?? null,
      remaining_work: visit.remaining_work ?? null,
      // Đề nghị gia hạn gần nhất (null = chưa đề nghị lần nào).
      extension: visit.extension_status ? {
        status: visit.extension_status,
        reason: visit.extension_reason ?? null,
        proposed_end: isoOrNull(visit.proposed_end),
        requested_at: isoOrNull(visit.extension_requested_at),
        decided_at: isoOrNull(visit.extension_decided_at),
        decision_notes: visit.extension_decision_notes ?? null,
      } : null,
    },
    request: {
      request_id: toId(req.request_id),
      request_code: req.request_code,
      request_status: req.request_status,
      status_label: STATUS_DISPLAY_MAP[req.request_status] || req.request_status,
      problem_description: req.problem_description ?? null,
      preferred_time: isoOrNull(req.preferred_time),
      preferred_time_end: isoOrNull(req.preferred_time_end),
      site_condition: req.site_condition ?? null,
      preferred_payment_method: req.preferred_payment_method ?? null,
      late_minutes: req.late_minutes == null ? null : Number(req.late_minutes),
      late_tier: req.late_tier ?? null,
      request_type: req.request_type ?? 'STANDARD',
      out_of_warranty: Boolean(req.out_of_warranty_at),
      out_of_warranty_reason: req.out_of_warranty_reason ?? null,
      // Đơn bảo hành: REWORK_FREE = khắc phục miễn phí; FOLLOW_UP_INSPECTION = kiểm tra hỗ trợ thành viên (miễn phí kiểm tra,
      // cần sửa / thay linh kiện thì lập báo giá cho khách duyệt như đơn thường, linh kiện giảm theo hạng).
      warranty_kind: req.warranty_kind ?? null,
      // Hạng khách lúc đặt + bảo hành của đơn (app thợ hiện "Khách hạng Vàng · BH 90 ngày").
      customer_tier_code: req.customer_tier_code ?? null,
      customer_tier_name: tierNameOf(req.customer_tier_code),
      warranty_days: req.warranty_days != null ? Number(req.warranty_days) : null,
      warranty_start_date: req.warranty_start_date ?? null,
      warranty_end_date: req.warranty_end_date ?? null,
      address_text: isActiveJob ? req.service_address_snapshot : areaOnlyAddress(req.service_address_snapshot),
      // Tọa độ nhà khách (null = địa chỉ chưa có tọa độ hoặc việc đã kết thúc): app dẫn đường, server kiểm tra bán kính check-in.
      service_location: isActiveJob ? toGeoPoint(req.service_latitude, req.service_longitude) : null,
      contact_name: req.contact_name_snapshot,
      contact_phone: isActiveJob
        ? req.contact_phone_snapshot
        : maskPhone(req.contact_phone_snapshot),
    },
    services: items.map((it) => ({
      request_service_id: toId(it.request_service_id),
      service_id: toId(it.service_id),
      service_name: it.service_name_snapshot,
      selected_price: Number(it.selected_price).toFixed(2),
      quantity: Math.max(1, Number(it.quantity) || 1),
    })),
    // Các bước thực hiện (checklist thi công) của PHẦN VIỆC thợ này phụ trách; null = không có quy trình.
    // Khách / văn phòng vẫn xem đủ quy trình qua customer-requests mapper.
    procedure: toProcedure(items.filter((it) => isOwnService(row, it))),
    progress: (visit.progress_updates || [])
      .slice()
      .sort((a, b) => new Date(a.recorded_at) - new Date(b.recorded_at))
      .map((p) => ({
        progress_id: toId(p.progress_id),
        progress_percent: Number(p.progress_percent),
        note: p.note ?? null,
        recorded_at: isoOrNull(p.recorded_at),
      })),
    // Include không ORDER BY -> sắp theo thứ tự tạo để phần tử cuối luôn là chẩn đoán mới nhất.
    diagnoses: sortById(visit.diagnoses, 'diagnosis_id').map((d) => ({
      diagnosis_id: toId(d.diagnosis_id),
      symptoms: d.symptoms,
      findings: d.findings,
      repair_recommendation: d.repair_recommendation,
      recorded_at: isoOrNull(d.recorded_at),
    })),
    material_usages: (visit.material_usages || []).map((mu) => ({
      usage_id: toId(mu.usage_id),
      material_id: toId(mu.material_id),
      material_name: mu.material?.material_name ?? null,
      unit_of_measure: mu.material?.unit_of_measure ?? null,
      used_quantity: Number(mu.used_quantity),
      notes: mu.notes ?? null,
      recorded_at: isoOrNull(mu.recorded_at),
    })),
    quotations: sortById(req.quotations, 'quotation_id').map((q) => ({
      quotation_id: toId(q.quotation_id),
      quotation_code: q.quotation_code,
      quotation_type: q.quotation_type,
      quotation_status: q.quotation_status,
      total_amount: Number(q.total_amount || 0).toFixed(2),
      sent_at: isoOrNull(q.sent_at),
      customer_decision: q.customer_decision ?? null,
      rejection_reason: q.rejection_reason ?? q.revision_note ?? null,
      revision_note: q.revision_note ?? null,
      items: sortById(q.items, 'quotation_item_id').map((qi) => ({
        quotation_item_id: toId(qi.quotation_item_id),
        item_type: qi.item_type,
        description_snapshot: qi.description_snapshot,
        quantity: Number(qi.quantity),
        unit_price: Number(qi.unit_price).toFixed(2),
        // Linh kiện thợ mua ngoài; ảnh biên lai xem bằng GET /uploads/:receipt_attachment_id.
        is_external_purchase: Boolean(qi.is_external_purchase),
        receipt_attachment_id: toId(qi.receipt_attachment_id),
      })),
    })),
  };
}
