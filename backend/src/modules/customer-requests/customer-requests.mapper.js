/**
 * MAPPER ZERO-LEAKAGE DTO CHO PHÂN HỆ YÊU CẦU SỬA CHỮA KHÁCH HÀNG (CUSTOMER REQUESTS)
 */
// Mapper = chọn đúng các trường được phép trả về app (không lộ cột nội bộ), đổi kiểu cho dễ dùng (số, giờ ISO).
// Hàm đổi 1 bước quy trình mẫu (số bước, tiêu đề, việc cần làm, số đo, có bắt chụp ảnh...) sang dạng trả app.
import { toProcedureTemplateStep } from '../service-catalog/service-catalog.mapper.js';
// Hàm tra tên hạng thành viên từ mã hạng (vd. mã hạng -> "Vàng").
import { tierNameOf } from '../../shared/constants/loyalty.js';

// Bảng đổi mã trạng thái đơn (tiếng Anh trong DB) sang chữ tiếng Việt để app hiện cho khách.
// Được dùng lại ở technician-jobs.mapper và office-requests.service.
export const STATUS_DISPLAY_MAP = {
  // Đơn mới, chưa có thợ / đã gán thợ / thợ đang làm.
  RECEIVED: 'Chờ tiếp nhận',
  ASSIGNED: 'Đã phân công thợ',
  IN_PROGRESS: 'Đang thực hiện',
  // Thợ đã kiểm tra, chờ khách duyệt báo giá / khách đã duyệt, đang sửa.
  DIAGNOSED_PENDING_QUOTATION: 'Chờ duyệt báo giá',
  READY_FOR_REPAIR: 'Đang sửa chữa',
  // Các bước sau khi sửa xong: nghiệm thu, thanh toán, còn nợ.
  PENDING_REVIEW: 'Chờ nghiệm thu',
  READY_FOR_ACCEPTANCE: 'Đã thanh toán · chờ nghiệm thu',
  PENDING_PAYMENT: 'Sửa xong · chờ kiểm tra và thanh toán',
  PARTIALLY_PAID_RECEIVABLE: 'Đã trả một phần · còn thiếu',
  // Kết thúc: hoàn thành, khách hủy, tổng đài hủy.
  COMPLETED: 'Hoàn thành',
  CANCELLED_BY_CUSTOMER: 'Khách hàng đã hủy',
  CANCELLED_BY_STAFF: 'Tổng đài đã hủy',
  // Riêng đơn bảo hành: chờ văn phòng thẩm định / thợ xác định ngoài bảo hành.
  WARRANTY_PENDING: 'Chờ thẩm định bảo hành',
  OUT_OF_WARRANTY: 'Ngoài bảo hành · chờ báo giá',
};

// Đổi id từ DB (BIGINT có thể là chuỗi) sang số cho app; id quá lớn (vượt giới hạn số an toàn của JS) thì giữ chuỗi.
const safeId = (val) => {
  // Không có giá trị -> trả null.
  if (val == null) return null;
  // num = id ở dạng số.
  const num = Number(val);
  // Số an toàn thì trả số, không thì trả chuỗi để không bị làm tròn sai.
  return Number.isSafeInteger(num) ? num : String(val);
};

// Đổi ngày giờ sang chuỗi ISO (vd. 2026-11-23T01:00:00.000Z) để app đọc thống nhất; không có -> null.
const toIso = (date) => (date ? new Date(date).toISOString() : null);

// Sắp tăng dần theo cột ID (BIGINT, có thể là chuỗi). Query include không ORDER BY nên Postgres trả thứ tự bất kỳ;
// app lấy phần tử cuối làm báo giá mới nhất -> báo giá và dòng báo giá luôn trả theo thứ tự tạo.
// list = danh sách cần sắp; key = tên cột id dùng để so (vd. 'quotation_id'). Tạo mảng mới, không sửa mảng gốc.
export const sortById = (list, key) => [...(list || [])].sort((a, b) => {
  // va, vb = id của 2 phần tử đang so.
  const va = a?.[key];
  const vb = b?.[key];
  // Đổi sang BigInt để so đúng cả id rất lớn; id thiếu / không phải số coi là 0.
  const x = (va != null && !Number.isNaN(Number(va))) ? BigInt(va) : 0n;
  const y = (vb != null && !Number.isNaN(Number(vb))) ? BigInt(vb) : 0n;
  // Trả -1 / 1 / 0 theo quy ước hàm sort (nhỏ đứng trước).
  return x < y ? -1 : x > y ? 1 : 0;
});

// DECIMAL từ DB (chuỗi) -> số đồng; thiếu cột -> 0.
const money = (v) => (v == null ? 0 : Number(v));

// Che bớt SĐT ở màn danh sách (vd. 0912****678) để lộ ít thông tin cá nhân; chi tiết đơn mới trả đủ số.
const maskPhone = (phone) => {
  // s = SĐT dạng chuỗi, bỏ khoảng trắng 2 đầu (null -> chuỗi rỗng).
  const s = String(phone || '').trim();
  // Số quá ngắn (dưới 7 ký tự) thì trả nguyên, không che.
  if (s.length < 7) return s;
  // Giữ 3 số đầu + 3 số cuối, giữa thay bằng ****.
  return `${s.slice(0, 3)}****${s.slice(-3)}`;
};

// Đổi 1 dòng đơn từ DB sang dạng tóm tắt trả app (màn "Đơn của tôi"); chi tiết đơn cũng dựa trên hàm này.
export function toCustomerRequestSummary(row) {
  // Không có đơn -> trả null.
  if (!row) return null;
  // items = các dòng dịch vụ của đơn (không có thì mảng rỗng).
  const items = row.items || [];
  // qtyOf = số lượng của 1 dòng; thiếu / sai thì coi là 1, tối thiểu 1.
  const qtyOf = (it) => Math.max(1, Number(it.quantity) || 1);
  // Tạm tính theo giá niêm yết × số lượng (chưa trừ giảm giá).
  const totalEstimatedPrice = items.reduce(
    (sum, it) => sum + (Number(it.selected_price) || 0) * qtyOf(it),
    0
  );

  // Object trả về app: chỉ gồm các trường dưới đây.
  return {
    // Mã đơn (số id + mã chữ REQ-...).
    request_id: safeId(row.request_id),
    request_code: row.request_code,
    // Trạng thái đơn (mã) + chữ tiếng Việt để hiện; mã lạ chưa có trong bảng thì hiện nguyên mã.
    request_status: row.request_status,
    status_label: STATUS_DISPLAY_MAP[row.request_status] || row.request_status,
    // Mô tả lỗi khách nhập lúc đặt.
    problem_description: row.problem_description,
    // Địa chỉ + người liên hệ chụp lúc đặt; SĐT bị che bớt ở màn danh sách.
    address: {
      address_text: row.service_address_snapshot,
      contact_name: row.contact_name_snapshot,
      contact_phone: maskPhone(row.contact_phone_snapshot),
    },
    // Khung giờ hẹn (bắt đầu / kết thúc) dạng ISO.
    preferred_time: toIso(row.preferred_time),
    preferred_time_end: toIso(row.preferred_time_end),
    // Loại nhà, cách thanh toán mong muốn, mã thợ khách muốn chỉ định (không có -> null).
    site_condition: row.site_condition ?? null,
    preferred_payment_method: row.preferred_payment_method ?? null,
    preferred_technician_code: row.preferred_technician_code ?? null,
    // Mã hạng thành viên của khách chụp lúc đặt đơn.
    customer_tier_code: row.customer_tier_code ?? null,
    // Tên hạng lúc đặt (app hiện "Bảo hành 90 ngày · Hạng Vàng").
    customer_tier_name: tierNameOf(row.customer_tier_code),
    // Số ngày bảo hành của đơn (null = đơn không có bảo hành).
    warranty_days: row.warranty_days != null ? Number(row.warranty_days) : null,
    // Ngày bắt đầu / hết hạn bảo hành (chỉ có sau khi nghiệm thu đạt).
    warranty_start_date: row.warranty_start_date ?? null,
    warranty_end_date: row.warranty_end_date ?? null,
    // Loại đơn: STANDARD (đơn thường) hoặc WARRANTY (đơn bảo hành); thiếu thì coi là STANDARD.
    request_type: row.request_type ?? 'STANDARD',
    // APP: khách đặt; HOTLINE: văn phòng đặt hộ; REWORK: đơn khắc phục văn phòng tạo.
    request_source: row.request_source ?? 'APP',
    // Đơn gốc mà đơn này bảo hành cho (đơn thường -> null).
    original_request_id: safeId(row.original_request_id),
    // Tổng số lượng dịch vụ trong đơn (cộng quantity các dòng).
    item_count: items.reduce((sum, it) => sum + qtyOf(it), 0),
    // Danh sách tên dịch vụ để app hiện 1 dòng tóm tắt.
    services_summary: items.map((it) => it.service_name_snapshot),
    // Tạm tính theo giá niêm yết, dạng chuỗi 2 số lẻ (vd. "250000.00").
    total_estimated_price: totalEstimatedPrice.toFixed(2),
    // Tiền chốt lúc đặt (server tính theo shared/pricing/formulas.js). Số phải trả cuối cùng: GET /:id/bill.
    // Tiền hàng, giảm giá sản phẩm, giảm giá combo + tên combo.
    goods_amount: money(row.goods_amount),
    product_discount_amount: money(row.product_discount_amount),
    combo_discount_amount: money(row.combo_discount_amount),
    combo_label: row.combo_label ?? null,
    // Mã voucher đã áp + số tiền voucher giảm.
    voucher_code: row.voucher_code_snapshot ?? null,
    voucher_discount_amount: money(row.voucher_discount_amount),
    // Tổng tạm tính sau mọi khoản giảm.
    estimated_total: money(row.estimated_total),
    // Đơn bảo hành thợ xác định ngoài phạm vi bảo hành -> tính tiền như đơn thường (app: outOfWarranty).
    out_of_warranty: Boolean(row.out_of_warranty_at),
    // Lý do thợ ghi khi xác định ngoài bảo hành.
    out_of_warranty_reason: row.out_of_warranty_reason ?? null,
    // Thợ check-in trễ (ghi lúc /arrive): app khách hiện "Thợ check-in trễ X phút" cạnh khoản bồi thường trên hóa đơn.
    late_minutes: row.late_minutes == null ? null : Number(row.late_minutes),
    // Mức trễ: soft / mid / severe (nhẹ / vừa / nặng).
    late_tier: row.late_tier ?? null,
    // Thời điểm tạo / cập nhật đơn.
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
    // Từng dòng dịch vụ: id, tên, giá lúc đặt, số lượng, ghi chú.
    items: items.map((it) => ({
      service_id: safeId(it.service_id),
      service_name: it.service_name_snapshot,
      selected_price: Number(it.selected_price).toFixed(2),
      quantity: qtyOf(it),
      notes: it.notes,
    })),
    // Các lượt thợ đến nhà (lượt 1, lượt 2...): trạng thái, giờ hẹn, việc đã làm, chữ ký khách, lý do hẹn lại.
    visits: (row.visits || []).map((v) => ({
      visit_number: safeId(v.visit_number),
      visit_status: v.visit_status,
      scheduled_start: toIso(v.scheduled_start),
      scheduled_end: toIso(v.scheduled_end),
      work_performed: v.work_performed,
      customer_signature: v.customer_signature ?? null,
      follow_up_reason: v.follow_up_reason ?? null,
    })),
    // Các báo giá của đơn, sắp theo thứ tự tạo (báo giá mới nhất ở cuối).
    quotations: sortById(row.quotations, 'quotation_id').map((q) => ({
      // Id, mã, loại, trạng thái báo giá.
      quotation_id: safeId(q.quotation_id),
      quotation_code: q.quotation_code,
      quotation_type: q.quotation_type,
      quotation_status: q.quotation_status,
      // Tổng tiền báo giá (chuỗi 2 số lẻ) + lúc thợ gửi.
      total_amount: Number(q.total_amount || 0).toFixed(2),
      sent_at: toIso(q.sent_at),
      // Quyết định của khách (APPROVED / REJECTED...), chưa quyết thì null.
      customer_decision: q.customer_decision ?? null,
      // Giữ tên trường API decision_time cho App; cột DB là decided_at (RP3).
      decision_time: toIso(q.decided_at),
      // Lý do từ chối; không có thì lấy ghi chú yêu cầu báo lại.
      rejection_reason: q.rejection_reason ?? q.revision_note ?? null,
      // Ghi chú khi khách yêu cầu báo giá lại.
      revision_note: q.revision_note ?? null,
      // Các dòng trong báo giá (SERVICE / MATERIAL / LABOR / OTHER), sắp theo thứ tự tạo.
      items: sortById(q.items, 'quotation_item_id').map((qi) => ({
        // Id, loại dòng, mô tả, số lượng, đơn giá.
        quotation_item_id: safeId(qi.quotation_item_id),
        item_type: qi.item_type,
        description_snapshot: qi.description_snapshot,
        quantity: Number(qi.quantity),
        unit_price: Number(qi.unit_price).toFixed(2),
        // Linh kiện thợ mua ngoài; ảnh biên lai xem bằng GET /uploads/:receipt_attachment_id.
        is_external_purchase: Boolean(qi.is_external_purchase),
        receipt_attachment_id: safeId(qi.receipt_attachment_id),
      })),
    })),
    // Đánh giá của khách cho đơn (chưa đánh giá -> null).
    review: row.review
      ? {
          // Số sao tổng + lời nhận xét.
          rating: Number(row.review.rating),
          review_text: row.review.review_text ?? null,
          // Ba điểm phụ: đúng giờ, thái độ, chuyên môn (không có -> null).
          punctuality_rating: row.review.punctuality_rating ? Number(row.review.punctuality_rating) : null,
          attitude_rating: row.review.attitude_rating ? Number(row.review.attitude_rating) : null,
          expertise_rating: row.review.expertise_rating ? Number(row.review.expertise_rating) : null,
          // Lúc khách gửi đánh giá.
          created_at: toIso(row.review.created_at),
        }
      : null,
    // Dòng thời gian của đơn: mỗi lần đổi trạng thái (từ đâu sang đâu, chữ tiếng Việt, lý do, lúc nào).
    timeline: (row.status_history || []).map((h) => ({
      previous_status: h.previous_status,
      new_status: h.new_status,
      status_label: STATUS_DISPLAY_MAP[h.new_status] || h.new_status,
      reason: h.reason,
      changed_at: toIso(h.changed_at || h.created_at),
    })),
  };
}

// Chẩn đoán của thợ cho khách đọc (app: diagnosisReport, mục Triệu chứng). Chỉ trả nội dung,
// không trả người ghi (recorded_by) hay visit_id nội bộ; visit_number để biết thuộc lượt đến nào.
export function toCustomerDiagnosis(d) {
  // Object trả app cho 1 lần chẩn đoán.
  return {
    // Id chẩn đoán + số thứ tự lượt đến (lấy từ visit kèm theo, không có thì từ cột visit_number).
    diagnosis_id: safeId(d.diagnosis_id),
    visit_number: safeId(d.visit?.visit_number ?? d.visit_number),
    // Triệu chứng, kết luận, hướng xử lý thợ ghi.
    symptoms: d.symptoms ?? null,
    findings: d.findings ?? null,
    repair_recommendation: d.repair_recommendation ?? null,
    // Lúc thợ ghi chẩn đoán.
    recorded_at: toIso(d.recorded_at),
  };
}

// Chi tiết 1 đơn cho app khách (GET /customer/requests/:id): tóm tắt + SĐT đầy đủ + quy trình + chẩn đoán.
export function toCustomerRequestDetail(row) {
  // Không có đơn -> trả null.
  if (!row) return null;
  // summary = phần tóm tắt dùng chung với màn danh sách.
  const summary = toCustomerRequestSummary(row);

  // Ghép phần tóm tắt với các phần chỉ có ở màn chi tiết.
  return {
    // Lấy toàn bộ trường của tóm tắt.
    ...summary,
    // Ghi đè address: ở màn chi tiết trả SĐT liên hệ đầy đủ (không che).
    address: {
      address_text: row.service_address_snapshot,
      contact_name: row.contact_name_snapshot,
      contact_phone: row.contact_phone_snapshot,
    },
    // Các bước thực hiện + % tiến độ của đơn.
    procedure: toProcedure(row.items),
    // Cũ -> mới (repository đã sắp theo lượt đến, giờ ghi); app lấy phần tử cuối làm chẩn đoán mới nhất.
    diagnoses: (row.diagnoses || []).map(toCustomerDiagnosis),
  };
}

// Các bước thực hiện của đơn, nhóm theo dòng dịch vụ (dùng chung cho app Khách và app Thợ).
// % tiến độ = số bước đã xong (DONE/SKIPPED) / tổng số bước. Đơn không có bước nào (đơn cũ, đơn bảo hành) -> null.
export function toProcedure(items = []) {
  // services = các dòng dịch vụ có ít nhất 1 bước, mỗi dòng kèm danh sách bước.
  const services = (items || [])
    .filter((it) => (it.procedure_steps || []).length > 0)
    .map((it) => ({
      // Id dòng dịch vụ trong đơn, id dịch vụ, tên dịch vụ.
      request_service_id: safeId(it.request_service_id),
      service_id: safeId(it.service_id),
      service_name: it.service_name_snapshot,
      // Thứ tự bước sắp ở đây (include của Sequelize không đảm bảo thứ tự).
      steps: [...it.procedure_steps].sort((a, b) => a.step_no - b.step_no).map((s) => ({
        // Id bước của đơn + phần mẫu (số bước, tiêu đề, việc cần làm, số đo, bắt chụp ảnh, bắt buộc).
        step_id: safeId(s.step_id),
        ...toProcedureTemplateStep(s),
        // Trạng thái bước (PENDING / DONE / SKIPPED), các mục đã tick, số đo đã nhập, ghi chú, lúc xong.
        status: s.step_status,
        checked_items: s.checked_items ?? [],
        measurements: s.measurements ?? {},
        note: s.note ?? null,
        done_at: toIso(s.done_at),
        // Có ảnh thì thêm photo_ids (id các ảnh đính kèm); không có thì bỏ hẳn trường này.
        ...(s.photos ? { photo_ids: s.photos.map((p) => safeId(p.attachment_id)) } : {}),
      })),
    }));
  // Không dịch vụ nào có bước -> trả null (app ẩn phần quy trình).
  if (!services.length) return null;
  // all = gộp mọi bước của mọi dịch vụ thành 1 danh sách, mỗi bước kèm tên dịch vụ.
  const all = services.flatMap((sv) => sv.steps.map((st) => ({ ...st, service_name: sv.service_name })));
  // done = số bước không còn PENDING (đã làm hoặc bỏ qua).
  const done = all.filter((st) => st.status !== 'PENDING').length;
  // next = bước đầu tiên còn PENDING (bước đang phải làm).
  const next = all.find((st) => st.status === 'PENDING');
  // Trả tiến độ cho app.
  return {
    // % tiến độ làm tròn, số bước xong, tổng số bước.
    progress_percent: Math.round((done / all.length) * 100),
    done_steps: done,
    total_steps: all.length,
    // Bước hiện tại (null nếu đã xong hết).
    current_step: next ? { step_id: next.step_id, service_name: next.service_name, step_no: next.step_no, title: next.title } : null,
    // Danh sách bước chia theo từng dịch vụ.
    services,
  };
}
