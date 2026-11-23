// Dùng lại từ mapper đơn của khách: nhãn tiếng Việt của trạng thái đơn, hàm dựng "các bước thực hiện", hàm sắp xếp theo id.
import { STATUS_DISPLAY_MAP, toProcedure, sortById } from '../customer-requests/customer-requests.mapper.js';
// toGeoPoint: đổi cặp vĩ độ / kinh độ lưu trong DB thành { latitude, longitude } dạng số (thiếu thì null).
import { toGeoPoint } from '../../shared/utils/geo.js';
// tierNameOf: đổi mã hạng khách (vd. gold) sang tên hiển thị (vd. "Vàng").
import { tierNameOf } from '../../shared/constants/loyalty.js';

// safeId: id từ DB (BIGINT có thể là chuỗi) -> trả số nếu đủ an toàn, còn quá lớn thì giữ chuỗi để không sai số.
const safeId = (v) => (v == null ? null : Number.isSafeInteger(Number(v)) ? Number(v) : String(v));
// iso: đổi ngày giờ sang chuỗi chuẩn ISO (vd. 2026-11-23T08:00:00.000Z) để app đọc thống nhất; không có thì null.
const iso = (d) => (d ? new Date(d).toISOString() : null);

// SĐT che giữa: 0912345678 -> 091****678.
export const maskPhone = (phone) => {
  // s: SĐT dạng chuỗi đã cắt khoảng trắng (không có SĐT thì chuỗi rỗng).
  const s = String(phone || '').trim();
  // SĐT quá ngắn (dưới 7 ký tự) thì không che được -> trả nguyên.
  if (s.length < 7) return s;
  // Giữ 3 số đầu + 3 số cuối, giữa thay bằng ****.
  return `${s.slice(0, 3)}****${s.slice(-3)}`;
};

// Địa chỉ chỉ còn khu vực: bỏ phần đầu có số nhà / ngõ ("12 ngõ 34, Phường Láng, Hà Nội" -> "Phường Láng, Hà Nội").
export const areaOnlyAddress = (text) => {
  // parts: tách địa chỉ theo dấu phẩy, cắt khoảng trắng, bỏ phần rỗng.
  const parts = String(text || '').split(',').map((p) => p.trim()).filter(Boolean);
  // Địa chỉ chỉ có 1 phần: nếu phần đó có số (số nhà) thì chỉ trả "Hà Nội"; không thì trả nguyên (rỗng -> null).
  if (parts.length <= 1) return parts[0] && /\d/.test(parts[0]) ? 'Hà Nội' : (parts[0] || null);
  // rest: bỏ phần ĐẦU TIÊN nếu nó chứa chữ số (số nhà / ngõ), giữ phường, quận, thành phố.
  const rest = parts.filter((p, i) => !(i === 0 && /\d/.test(p)));
  // Ghép lại thành chuỗi khu vực.
  return rest.join(', ');
};

// DTO cho app Thợ: chỉ trả thông tin cần để đến nhà khách và làm việc, không lộ dữ liệu nội bộ.
// Khi việc đã kết thúc (ENDED/CANCELLED), che SĐT, địa chỉ (chỉ còn khu vực) và tọa độ nhà khách để chống rò rỉ PII.
// (mapper = hàm chọn và đổi tên các trường từ dữ liệu DB thành đúng dạng app cần.)
export function toTechnicianJob(row) {
  // Không có dữ liệu (không tìm thấy việc) -> trả null.
  if (!row) return null;
  // visit: lượt đến nhà khách của phân công; thiếu thì dùng đối tượng rỗng để không lỗi khi đọc trường con.
  const visit = row.visit || {};
  // req: đơn sửa chữa gắn với lượt đến.
  const req = visit.request || {};
  // items: các dịch vụ khách đã đặt trong đơn.
  const items = req.items || [];
  // isActiveJob: thợ còn đang giữ việc -> được xem đầy đủ SĐT, địa chỉ, tọa độ của khách.
  const isActiveJob = row.assignment_status === 'ACTIVE';

  return {
    // Mã phân công (app dùng làm :id cho các API /technician/jobs/:id) và trạng thái ACTIVE / ENDED / CANCELLED.
    assignment_id: safeId(row.assignment_id),
    assignment_status: row.assignment_status,
    // Giữ tên trường API assigned_time cho App; cột DB là assigned_at (RP3).
    assigned_time: iso(row.assigned_at),
    // Lúc thợ bắt đầu làm và lúc thợ nộp biên bản hoàn thành.
    started_at: iso(row.started_at),
    completed_at: iso(row.completed_at),
    // Ghi chú của phân công và nguồn phân công (vd. SELF_ACCEPT = thợ tự nhận).
    notes: row.notes ?? null,
    assignment_source: row.assignment_source ?? null,
    // Hành trình: travel_started_at có giá trị và chưa arrived_at = app hiển thị "Đang đến".
    travel_started_at: iso(row.travel_started_at),
    // Lúc thợ check-in tại nhà khách.
    arrived_at: iso(row.arrived_at),
    // Tọa độ + sai số GPS lúc check-in; chỉ có khi đã check-in và có lưu tọa độ, không thì null.
    check_in: row.arrived_at && row.check_in_latitude != null
      ? { latitude: Number(row.check_in_latitude), longitude: Number(row.check_in_longitude), accuracy: row.check_in_accuracy == null ? null : Number(row.check_in_accuracy) }
      : null,
    // Lúc phân công kết thúc và lý do (vd. trả việc kèm mức + lý do).
    ended_at: iso(row.ended_at),
    end_reason: row.end_reason ?? null,
    // Thông tin lượt đến (repair_visit).
    visit: {
      // Lượt đến thứ mấy của đơn và trạng thái lượt đến (SCHEDULED / IN_PROGRESS / WORK_COMPLETED...).
      visit_number: safeId(visit.visit_number),
      visit_status: visit.visit_status,
      // Khung giờ hẹn của lượt đến.
      scheduled_start: iso(visit.scheduled_start),
      scheduled_end: iso(visit.scheduled_end),
      // Nội dung biên bản hoàn thành: việc đã làm, kết quả chạy thử, tình trạng bàn giao.
      work_performed: visit.work_performed ?? null,
      testing_result: visit.testing_result ?? null,
      handover_result: visit.handover_result ?? null,
      // Danh sách mục an toàn đã xác nhận; không phải mảng thì trả mảng rỗng để app khỏi lỗi.
      safety_checklist: Array.isArray(visit.safety_checklist) ? visit.safety_checklist : [],
      // Chữ ký / xác nhận của khách.
      customer_signature: visit.customer_signature ?? null,
      // Lý do hẹn tái khám và phần việc còn lại (nếu thợ đã hẹn tái khám).
      follow_up_reason: visit.follow_up_reason ?? null,
      remaining_work: visit.remaining_work ?? null,
      // Đề nghị gia hạn gần nhất (null = chưa đề nghị lần nào).
      extension: visit.extension_status ? {
        // Trạng thái đề nghị (vd. PENDING = chờ văn phòng duyệt) và lý do thợ ghi.
        status: visit.extension_status,
        reason: visit.extension_reason ?? null,
        // Giờ kết thúc mới đề xuất, lúc gửi đề nghị, lúc văn phòng quyết định.
        proposed_end: iso(visit.proposed_end),
        requested_at: iso(visit.extension_requested_at),
        decided_at: iso(visit.extension_decided_at),
        // Ghi chú của văn phòng khi duyệt / từ chối.
        decision_notes: visit.extension_decision_notes ?? null,
      } : null,
    },
    // Thông tin đơn sửa chữa (service_request) mà thợ cần để làm việc.
    request: {
      // Mã đơn (số) và mã đơn hiển thị (vd. REQ-...).
      request_id: safeId(req.request_id),
      request_code: req.request_code,
      // Trạng thái đơn dạng mã và nhãn tiếng Việt (không có nhãn thì hiện nguyên mã).
      request_status: req.request_status,
      status_label: STATUS_DISPLAY_MAP[req.request_status] || req.request_status,
      // Mô tả lỗi khách nhập lúc đặt.
      problem_description: req.problem_description ?? null,
      // Khung giờ khách mong muốn.
      preferred_time: iso(req.preferred_time),
      preferred_time_end: iso(req.preferred_time_end),
      // Tình trạng hiện trường khách mô tả và cách thanh toán khách chọn (tiền mặt / chuyển khoản).
      site_condition: req.site_condition ?? null,
      preferred_payment_method: req.preferred_payment_method ?? null,
      // Số phút trễ và mức trễ đã ghi lúc thợ check-in (chưa trễ / chưa check-in thì null).
      late_minutes: req.late_minutes == null ? null : Number(req.late_minutes),
      late_tier: req.late_tier ?? null,
      // Loại đơn: STANDARD (thường) hoặc WARRANTY (bảo hành); thiếu thì coi là STANDARD.
      request_type: req.request_type ?? 'STANDARD',
      // Đơn bảo hành đã bị thợ chuyển "ngoài bảo hành" chưa (true / false) và lý do.
      out_of_warranty: Boolean(req.out_of_warranty_at),
      out_of_warranty_reason: req.out_of_warranty_reason ?? null,
      // Hạng khách lúc đặt + bảo hành của đơn (app thợ hiện "Khách hạng Vàng · BH 90 ngày").
      customer_tier_code: req.customer_tier_code ?? null,
      customer_tier_name: tierNameOf(req.customer_tier_code),
      // Số ngày bảo hành và ngày bắt đầu / kết thúc bảo hành của đơn.
      warranty_days: req.warranty_days != null ? Number(req.warranty_days) : null,
      warranty_start_date: req.warranty_start_date ?? null,
      warranty_end_date: req.warranty_end_date ?? null,
      // Địa chỉ: còn giữ việc thì trả đầy đủ; việc đã kết thúc thì chỉ còn khu vực (bỏ số nhà).
      address_text: isActiveJob ? req.service_address_snapshot : areaOnlyAddress(req.service_address_snapshot),
      // Tọa độ nhà khách (null = địa chỉ chưa có tọa độ hoặc việc đã kết thúc): app dẫn đường, server kiểm tra bán kính check-in.
      service_location: isActiveJob ? toGeoPoint(req.service_latitude, req.service_longitude) : null,
      // Tên người liên hệ tại nhà khách.
      contact_name: req.contact_name_snapshot,
      // SĐT liên hệ: còn giữ việc thì đầy đủ để gọi khách; việc đã kết thúc thì che giữa (091****678).
      contact_phone: isActiveJob
        ? req.contact_phone_snapshot
        : maskPhone(req.contact_phone_snapshot),
    },
    // Các dịch vụ khách đã đặt trong đơn.
    services: items.map((it) => ({
      // Mã dòng dịch vụ trong đơn và mã dịch vụ trong danh mục.
      request_service_id: safeId(it.request_service_id),
      service_id: safeId(it.service_id),
      // Tên dịch vụ chụp lại lúc đặt (đổi tên trong danh mục sau này không ảnh hưởng đơn cũ).
      service_name: it.service_name_snapshot,
      // Giá đã chọn lúc đặt, dạng chuỗi 2 số lẻ (vd. "150000.00").
      selected_price: Number(it.selected_price).toFixed(2),
      // Số lượng, tối thiểu 1 (dữ liệu thiếu / sai thì coi là 1).
      quantity: Math.max(1, Number(it.quantity) || 1),
    })),
    // Các bước thực hiện (checklist thi công); null = đơn không có quy trình.
    procedure: toProcedure(items),
    // Lịch sử cập nhật tiến độ, sắp theo thời gian ghi từ cũ đến mới.
    progress: (visit.progress_updates || [])
      // slice(): tạo bản sao để sắp xếp không làm đổi mảng gốc.
      .slice()
      .sort((a, b) => new Date(a.recorded_at) - new Date(b.recorded_at))
      .map((p) => ({
        // Mã dòng tiến độ (app dùng để sửa / xóa ghi chú), % hoàn thành, ghi chú, thời điểm ghi.
        progress_id: safeId(p.progress_id),
        progress_percent: Number(p.progress_percent),
        note: p.note ?? null,
        recorded_at: iso(p.recorded_at),
      })),
    // Include không ORDER BY -> sắp theo thứ tự tạo để phần tử cuối luôn là chẩn đoán mới nhất.
    diagnoses: sortById(visit.diagnoses, 'diagnosis_id').map((d) => ({
      // Mã bản chẩn đoán (app dùng để sửa), triệu chứng, nguyên nhân, đề xuất sửa, lúc ghi.
      diagnosis_id: safeId(d.diagnosis_id),
      symptoms: d.symptoms,
      findings: d.findings,
      repair_recommendation: d.repair_recommendation,
      recorded_at: iso(d.recorded_at),
    })),
    // Vật tư thợ đã ghi dùng cho lượt đến này.
    material_usages: (visit.material_usages || []).map((mu) => ({
      // Mã dòng vật tư (app dùng để sửa / xóa) và mã vật tư trong danh mục.
      usage_id: safeId(mu.usage_id),
      material_id: safeId(mu.material_id),
      // Tên vật tư và đơn vị tính lấy từ danh mục (thiếu thì null).
      material_name: mu.material?.material_name ?? null,
      unit_of_measure: mu.material?.unit_of_measure ?? null,
      // Số lượng đã dùng, ghi chú, lúc ghi.
      used_quantity: Number(mu.used_quantity),
      notes: mu.notes ?? null,
      recorded_at: iso(mu.recorded_at),
    })),
    // Các báo giá của đơn, sắp theo thứ tự tạo (cũ -> mới).
    quotations: sortById(req.quotations, 'quotation_id').map((q) => ({
      // Mã báo giá (số) và mã hiển thị (QT-...).
      quotation_id: safeId(q.quotation_id),
      quotation_code: q.quotation_code,
      // Loại: INITIAL (trước khi đi) / SUPPLEMENTAL (phát sinh); trạng thái: SENT, APPROVED, REJECTED...
      quotation_type: q.quotation_type,
      quotation_status: q.quotation_status,
      // Tổng tiền báo giá, dạng chuỗi 2 số lẻ.
      total_amount: Number(q.total_amount || 0).toFixed(2),
      // Lúc gửi báo giá cho khách và quyết định của khách.
      sent_at: iso(q.sent_at),
      customer_decision: q.customer_decision ?? null,
      // Lý do khách từ chối; không có thì lấy ghi chú yêu cầu báo giá lại.
      rejection_reason: q.rejection_reason ?? q.revision_note ?? null,
      // Ghi chú khách gửi khi yêu cầu báo giá lại.
      revision_note: q.revision_note ?? null,
      // Các dòng của báo giá, sắp theo thứ tự tạo.
      items: sortById(q.items, 'quotation_item_id').map((qi) => ({
        // Mã dòng báo giá (app dùng để gắn biên lai) và loại dòng.
        quotation_item_id: safeId(qi.quotation_item_id),
        item_type: qi.item_type,
        // Mô tả dòng, số lượng, đơn giá (chuỗi 2 số lẻ).
        description_snapshot: qi.description_snapshot,
        quantity: Number(qi.quantity),
        unit_price: Number(qi.unit_price).toFixed(2),
        // Linh kiện thợ mua ngoài; ảnh biên lai xem bằng GET /uploads/:receipt_attachment_id.
        is_external_purchase: Boolean(qi.is_external_purchase),
        receipt_attachment_id: safeId(qi.receipt_attachment_id),
      })),
    })),
  };
}
