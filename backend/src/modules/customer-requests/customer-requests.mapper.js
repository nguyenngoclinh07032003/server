/**
 * MAPPER ZERO-LEAKAGE DTO CHO PHÂN HỆ YÊU CẦU SỬA CHỮA KHÁCH HÀNG (CUSTOMER REQUESTS)
 */
import { toProcedureTemplateStep } from '../service-catalog/service-catalog.mapper.js';
import { toMaterialWarranty } from '../material-warranties/material-warranties.policy.js';
import { tierNameOf } from '../../shared/constants/loyalty.js';
import { warrantyInfo } from './warranty-policy.js';
import { isoOrNull } from '../../shared/utils/format.js';

// warranty_start_date / warranty_end_date trả cho app: đơn thường lấy đúng ngày của thẻ bảo hành dịch vụ (null khi không có
// dịch vụ bảo hành hoặc chưa nghiệm thu); đơn bảo hành / khắc phục (không có thẻ) giữ nguyên giá trị cột.
function serviceWarrantyDates(row) {
  if (row.request_type !== 'STANDARD') {
    return { warranty_start_date: row.warranty_start_date ?? null, warranty_end_date: row.warranty_end_date ?? null };
  }
  const card = warrantyInfo(row);
  return { warranty_start_date: card?.starts_at ?? null, warranty_end_date: card?.expires_at ?? null };
}

// Bảng đổi mã trạng thái đơn (tiếng Anh trong DB) sang chữ tiếng Việt để app hiện cho khách.
// Được dùng lại ở technician-jobs.mapper và office-requests.service.
export const STATUS_DISPLAY_MAP = {
  RECEIVED: 'Chờ tiếp nhận',
  ASSIGNED: 'Đã phân công thợ',
  IN_PROGRESS: 'Đang thực hiện',
  DIAGNOSED_PENDING_QUOTATION: 'Chờ duyệt báo giá',
  READY_FOR_REPAIR: 'Đang sửa chữa',
  PENDING_REVIEW: 'Chờ nghiệm thu',
  READY_FOR_ACCEPTANCE: 'Đã thanh toán · chờ nghiệm thu',
  PENDING_PAYMENT: 'Sửa xong · chờ kiểm tra và thanh toán',
  PARTIALLY_PAID_RECEIVABLE: 'Đã trả một phần · còn thiếu',
  COMPLETED: 'Hoàn thành',
  CANCELLED_BY_CUSTOMER: 'Khách hàng đã hủy',
  CANCELLED_BY_STAFF: 'Tổng đài đã hủy',
  WARRANTY_PENDING: 'Chờ thẩm định bảo hành',
  OUT_OF_WARRANTY: 'Ngoài bảo hành · chờ báo giá',
};

// ID BIGINT -> number nếu nằm trong safe-integer, ngược lại giữ chuỗi; null -> null.
const safeId = (val) => {
  if (val == null) return null;
  const num = Number(val);
  return Number.isSafeInteger(num) ? num : String(val);
};


// Sắp tăng dần theo cột ID (BIGINT, có thể là chuỗi). Query include không ORDER BY nên Postgres trả thứ tự bất kỳ;
// app lấy phần tử cuối làm báo giá mới nhất -> báo giá và dòng báo giá luôn trả theo thứ tự tạo.
// list = danh sách cần sắp; key = tên cột id dùng để so (vd. 'quotation_id'). Tạo mảng mới, không sửa mảng gốc.
export const sortById = (list, key) => [...(list || [])].sort((a, b) => {
  const va = a?.[key];
  const vb = b?.[key];
  const x = (va != null && !Number.isNaN(Number(va))) ? BigInt(va) : 0n;
  const y = (vb != null && !Number.isNaN(Number(vb))) ? BigInt(vb) : 0n;
  return x < y ? -1 : x > y ? 1 : 0;
});

// DECIMAL từ DB (chuỗi) -> số đồng; thiếu cột -> 0.
const money = (v) => (v == null ? 0 : Number(v));

// Che giữa số điện thoại (3 số đầu + **** + 3 số cuối); chuỗi dưới 7 ký tự trả nguyên.
const maskPhone = (phone) => {
  const s = String(phone || '').trim();
  if (s.length < 7) return s;
  return `${s.slice(0, 3)}****${s.slice(-3)}`;
};

// DTO đơn cho app Khách (danh sách): dịch vụ, lượt đến, báo giá, đánh giá, lịch sử trạng thái.
// Lưu ý: số điện thoại liên hệ bị che; bản chi tiết (toCustomerRequestDetail) mới trả số đầy đủ.
export function toCustomerRequestSummary(row) {
  if (!row) return null;
  const items = row.items || [];
  const qtyOf = (it) => Math.max(1, Number(it.quantity) || 1);
  // Tạm tính theo giá niêm yết × số lượng (chưa trừ giảm giá).
  const totalEstimatedPrice = items.reduce(
    (sum, it) => sum + (Number(it.selected_price) || 0) * qtyOf(it),
    0
  );

  return {
    request_id: safeId(row.request_id),
    request_code: row.request_code,
    request_status: row.request_status,
    status_label: STATUS_DISPLAY_MAP[row.request_status] || row.request_status,
    problem_description: row.problem_description,
    address: {
      address_text: row.service_address_snapshot,
      contact_name: row.contact_name_snapshot,
      contact_phone: maskPhone(row.contact_phone_snapshot),
    },
    preferred_time: isoOrNull(row.preferred_time),
    preferred_time_end: isoOrNull(row.preferred_time_end),
    site_condition: row.site_condition ?? null,
    preferred_payment_method: row.preferred_payment_method ?? null,
    preferred_technician_code: row.preferred_technician_code ?? null,
    customer_tier_code: row.customer_tier_code ?? null,
    // Tên hạng lúc đặt (app hiện "Bảo hành 90 ngày · Hạng Vàng").
    customer_tier_name: tierNameOf(row.customer_tier_code),
    warranty_days: row.warranty_days != null ? Number(row.warranty_days) : null,
    // Ngày bảo hành DỊCH VỤ (cùng thẻ warranty): đơn thường không có dịch vụ bảo hành -> null (kể cả đơn cũ đã lỡ ghi
    // ngày giai đoạn 1), để app không hiểu nhầm là có bảo hành (đặc tả 01/12/2026). Đơn bảo hành / khắc phục giữ nguyên cột.
    ...serviceWarrantyDates(row),
    request_type: row.request_type ?? 'STANDARD',
    // APP: khách đặt; HOTLINE: văn phòng đặt hộ; REWORK: đơn khắc phục văn phòng tạo.
    request_source: row.request_source ?? 'APP',
    original_request_id: safeId(row.original_request_id),
    item_count: items.reduce((sum, it) => sum + qtyOf(it), 0),
    services_summary: items.map((it) => it.service_name_snapshot),
    total_estimated_price: totalEstimatedPrice.toFixed(2),
    // Tiền chốt lúc đặt (server tính theo shared/pricing/formulas.js). Số phải trả cuối cùng: GET /:id/bill.
    goods_amount: money(row.goods_amount),
    product_discount_amount: money(row.product_discount_amount),
    combo_discount_amount: money(row.combo_discount_amount),
    combo_label: row.combo_label ?? null,
    voucher_code: row.voucher_code_snapshot ?? null,
    voucher_discount_amount: money(row.voucher_discount_amount),
    estimated_total: money(row.estimated_total),
    // Đơn bảo hành thợ xác định ngoài phạm vi bảo hành -> tính tiền như đơn thường (app: outOfWarranty).
    out_of_warranty: Boolean(row.out_of_warranty_at),
    out_of_warranty_reason: row.out_of_warranty_reason ?? null,
    // Bảo hành 2 giai đoạn: đơn bảo hành là REWORK_FREE (khắc phục miễn phí) hay FOLLOW_UP_INSPECTION (kiểm tra hỗ trợ
    // thành viên, sửa thì có báo giá); đơn thường có hạng + hạn giai đoạn 2 sau khi nghiệm thu PASSED.
    warranty_kind: row.warranty_kind ?? null,
    membership_tier_code: row.membership_tier_code ?? null,
    membership_support_days: row.membership_support_days == null ? null : Number(row.membership_support_days),
    membership_support_end_date: row.membership_support_end_date ?? null,
    // Thợ check-in trễ (ghi lúc /arrive): app khách hiện "Thợ check-in trễ X phút" cạnh khoản bồi thường trên hóa đơn.
    late_minutes: row.late_minutes == null ? null : Number(row.late_minutes),
    late_tier: row.late_tier ?? null,
    created_at: isoOrNull(row.created_at),
    updated_at: isoOrNull(row.updated_at),
    items: items.map((it) => ({
      service_id: safeId(it.service_id),
      service_name: it.service_name_snapshot,
      selected_price: Number(it.selected_price).toFixed(2),
      quantity: qtyOf(it),
      notes: it.notes,
    })),
    visits: (row.visits || []).map((v) => ({
      visit_number: safeId(v.visit_number),
      visit_status: v.visit_status,
      scheduled_start: isoOrNull(v.scheduled_start),
      scheduled_end: isoOrNull(v.scheduled_end),
      work_performed: v.work_performed,
      customer_signature: v.customer_signature ?? null,
      follow_up_reason: v.follow_up_reason ?? null,
    })),
    quotations: sortById(row.quotations, 'quotation_id').map((q) => ({
      quotation_id: safeId(q.quotation_id),
      quotation_code: q.quotation_code,
      quotation_type: q.quotation_type,
      quotation_status: q.quotation_status,
      total_amount: Number(q.total_amount || 0).toFixed(2),
      sent_at: isoOrNull(q.sent_at),
      customer_decision: q.customer_decision ?? null,
      // Giữ tên trường API decision_time cho App; cột DB là decided_at (RP3).
      decision_time: isoOrNull(q.decided_at),
      rejection_reason: q.rejection_reason ?? q.revision_note ?? null,
      revision_note: q.revision_note ?? null,
      items: sortById(q.items, 'quotation_item_id').map((qi) => ({
        quotation_item_id: safeId(qi.quotation_item_id),
        item_type: qi.item_type,
        description_snapshot: qi.description_snapshot,
        quantity: Number(qi.quantity),
        unit_price: Number(qi.unit_price).toFixed(2),
        // Linh kiện thợ mua ngoài; ảnh biên lai xem bằng GET /uploads/:receipt_attachment_id.
        is_external_purchase: Boolean(qi.is_external_purchase),
        receipt_attachment_id: safeId(qi.receipt_attachment_id),
        // Bảo hành linh kiện của dòng (cũ trước; dòng đang hiệu lực là PENDING / VALID / EXPIRING_SOON / OUT_OF_WARRANTY).
        // Chỉ chi tiết đơn có (danh sách đơn không tải) -> [].
        warranties: sortById(qi.warranties, 'material_warranty_id').map((w) => toMaterialWarranty(w)),
        // Web văn phòng: linh kiện mua ngoài đã có ảnh hóa đơn, báo giá đã duyệt nhưng chưa có bảo hành đang mở
        // -> cần nhân viên nhập số ngày (PUT /office/requests/:id/quotation-items/:itemId/warranty).
        // null khi không tải bảo hành (danh sách đơn).
        warranty_entry_required: Array.isArray(qi.warranties)
          ? Boolean(qi.is_external_purchase && qi.receipt_attachment_id && q.quotation_status === 'APPROVED'
            && !qi.warranties.some((w) => ['PENDING', 'ACTIVE'].includes(w.warranty_status)))
          : null,
      })),
    })),
    review: row.review
      ? {
          rating: Number(row.review.rating),
          review_text: row.review.review_text ?? null,
          punctuality_rating: row.review.punctuality_rating ? Number(row.review.punctuality_rating) : null,
          attitude_rating: row.review.attitude_rating ? Number(row.review.attitude_rating) : null,
          expertise_rating: row.review.expertise_rating ? Number(row.review.expertise_rating) : null,
          created_at: isoOrNull(row.review.created_at),
        }
      : null,
    timeline: (row.status_history || []).map((h) => ({
      previous_status: h.previous_status,
      new_status: h.new_status,
      status_label: STATUS_DISPLAY_MAP[h.new_status] || h.new_status,
      reason: h.reason,
      changed_at: isoOrNull(h.changed_at || h.created_at),
    })),
  };
}

// Chẩn đoán của thợ cho khách đọc (app: diagnosisReport, mục Triệu chứng). Chỉ trả nội dung,
// không trả người ghi (recorded_by) hay visit_id nội bộ; visit_number để biết thuộc lượt đến nào.
export function toCustomerDiagnosis(d) {
  return {
    diagnosis_id: safeId(d.diagnosis_id),
    visit_number: safeId(d.visit?.visit_number ?? d.visit_number),
    symptoms: d.symptoms ?? null,
    findings: d.findings ?? null,
    repair_recommendation: d.repair_recommendation ?? null,
    recorded_at: isoOrNull(d.recorded_at),
  };
}

// DTO chi tiết đơn: như bản tóm tắt + SĐT liên hệ không che, các bước thực hiện và chẩn đoán của thợ.
export function toCustomerRequestDetail(row) {
  if (!row) return null;
  const summary = toCustomerRequestSummary(row);

  return {
    ...summary,
    address: {
      address_text: row.service_address_snapshot,
      contact_name: row.contact_name_snapshot,
      contact_phone: row.contact_phone_snapshot,
    },
    procedure: toProcedure(row.items),
    // Cũ -> mới (repository đã sắp theo lượt đến, giờ ghi); app lấy phần tử cuối làm chẩn đoán mới nhất.
    diagnoses: (row.diagnoses || []).map(toCustomerDiagnosis),
    // Thẻ bảo hành điện tử 2 giai đoạn (đơn thường; đơn bảo hành -> null), cùng dạng với GET /office/requests/:id.
    warranty: warrantyInfo(row),
  };
}

// Các bước thực hiện của đơn, nhóm theo dòng dịch vụ (dùng chung cho app Khách và app Thợ).
// % tiến độ = số bước đã xong (DONE/SKIPPED) / tổng số bước. Đơn không có bước nào (đơn cũ, đơn bảo hành) -> null.
export function toProcedure(items = []) {
  const services = (items || [])
    .filter((it) => (it.procedure_steps || []).length > 0)
    .map((it) => ({
      request_service_id: safeId(it.request_service_id),
      service_id: safeId(it.service_id),
      service_name: it.service_name_snapshot,
      // Thứ tự bước sắp ở đây (include của Sequelize không đảm bảo thứ tự).
      steps: [...it.procedure_steps].sort((a, b) => a.step_no - b.step_no).map((s) => ({
        step_id: safeId(s.step_id),
        ...toProcedureTemplateStep(s),
        status: s.step_status,
        checked_items: s.checked_items ?? [],
        note: s.note ?? null,
        done_at: isoOrNull(s.done_at),
        ...(s.photos ? { photo_ids: s.photos.map((p) => safeId(p.attachment_id)) } : {}),
      })),
    }));
  if (!services.length) return null;
  const all = services.flatMap((sv) => sv.steps.map((st) => ({ ...st, service_name: sv.service_name })));
  const done = all.filter((st) => st.status !== 'PENDING').length;
  const next = all.find((st) => st.status === 'PENDING');
  return {
    progress_percent: Math.round((done / all.length) * 100),
    done_steps: done,
    total_steps: all.length,
    current_step: next ? { step_id: next.step_id, service_name: next.service_name, step_no: next.step_no, title: next.title } : null,
    services,
  };
}
