import { addDaysYmd, diffDaysYmd, vnParts, vnYmd, ymdOf } from '../../shared/utils/vn-date.js';
import { env } from '../../config/env.js';
import { tierByCode, tierForPoints } from '../../shared/constants/loyalty.js';

// Xuất lại 2 hàm ngày để nơi khác import chung từ file luật bảo hành này.
export { addDaysYmd, diffDaysYmd };


// Thời hạn tái khám / tái sửa chữa miễn phí 100% (Giai đoạn 1): áp dụng cho MỌI dịch vụ sau nghiệm thu PASSED.
export const REWORK_FREE_DAYS = 3;

// Thời hạn bảo hành (tài liệu E-Warranty 22/11/2026, cập nhật 27/11/2026):
// - Giai đoạn 1 (tái khám / tái sửa chữa miễn phí): 3 ngày cho mọi đơn thường sau nghiệm thu PASSED.
// - Giai đoạn 2 (bảo hành dịch vụ): chỉ đơn có dịch vụ đặt warranty_days > 0 (dịch vụ vệ sinh, bơm ga... thì không có).
// Bắt đầu từ ngày sau ngày biên bản nghiệm thu PASSED (chốt 24/11); còn <= 7 ngày là "sắp hết hạn".
export const EXPIRING_SOON_DAYS = 7;

// Khoảng tái khám / bảo hành giai đoạn 1 của một đơn — một nguồn cho thẻ (warrantyInfo) và quyền gửi yêu cầu.
// state: NOT_STARTED (chưa có biên bản PASSED) | STARTED (có ngày bắt đầu / hết hạn).
function warrantyWindow(request) {
  if (!request.warranty_start_date || !request.warranty_end_date) {
    return { state: 'NOT_STARTED', days: REWORK_FREE_DAYS };
  }
  const startYmd = ymdOf(request.warranty_start_date);
  const endYmd = ymdOf(request.warranty_end_date);
  return { state: 'STARTED', startYmd, endYmd, days: diffDaysYmd(startYmd, endYmd) };
}

// Số ngày bảo hành của đơn = số lớn nhất trong các dịch vụ có bảo hành; không dịch vụ nào có -> null (không có GĐ2).
export function warrantyDaysForServices(services) {
  const days = services.map((s) => Number(s.warranty_days)).filter((d) => d > 0);
  return days.length ? Math.max(...days) : null;
}

// Mã bảo hành điện tử = "BH-" + mã đơn gốc.
export const warrantyCodeOf = (requestCode) => `BH-${requestCode}`;

// Đơn có bảo hành dịch vụ khi có ít nhất một dịch vụ bảo hành (số ngày chụp lúc đặt > 0). Không có -> không có thẻ BH-,
// không vào sổ bảo hành, khách không tự gửi yêu cầu bảo hành (đặc tả bảo hành & đơn khắc phục 01/12/2026).
export const hasServiceWarranty = (request) => Number(request?.warranty_days) > 0;

// Tái khám & bảo hành (dịch vụ và linh kiện) hiệu lực NGAY TỪ ngày nghiệm thu PASSED (ngày hoàn thành), theo giờ VN
// (01/12/2026; trước đó từ 24/11/2026 là ngày SAU ngày nghiệm thu).
export const warrantyStartYmd = (acceptedAt = new Date()) => vnYmd(new Date(acceptedAt));

// Ngày Giai đoạn 1 (tái khám / tái sửa chữa miễn phí 3 ngày) khi đơn được nghiệm thu đạt (PASSED).
// Dùng chung cho văn phòng lập biên bản (office-records) và nghiệm thu tự động payOS (billing).
// MỌI đơn thường (kể cả dịch vụ không có bảo hành như vệ sinh, bơm ga) đều được hưởng 3 ngày Giai đoạn 1; chỉ ghi một lần.
// Bắt đầu = ngày nghiệm thu (giờ VN, xem warrantyStartYmd); hết hạn = bắt đầu + 3 ngày.
// Đặc tả 01/12/2026: đơn KHÔNG có dịch vụ bảo hành (vệ sinh, bơm ga...) không ghi ngày bảo hành nào — 72 giờ khắc phục
// miễn phí của các đơn này do văn phòng tạo đơn KP- (POST /office/requests/:id/rework), không phải thẻ bảo hành.
export function warrantyOnAcceptance(request, { outcome, acceptedAt = new Date() } = {}) {
  if (outcome !== 'PASSED' || request?.request_type !== 'STANDARD' || request?.warranty_start_date) return null;
  if (!hasServiceWarranty(request)) return null;
  const start = warrantyStartYmd(acceptedAt);
  return { warranty_start_date: start, warranty_end_date: addDaysYmd(start, REWORK_FREE_DAYS) };
}

// ===== Mô hình 2 giai đoạn (cập nhật 27/11/2026) =====
// Giai đoạn 1 FREE_WARRANTY (Tái khám / tái sửa chữa): cố định 3 ngày, MỌI dịch vụ đều có (miễn phí 100%, giữ toàn bộ dịch vụ đơn gốc).
// Giai đoạn 2 MEMBERSHIP_SUPPORT (Bảo hành dịch vụ sửa chữa): CHỈ đơn có dịch vụ được bảo hành (request.warranty_days > 0);
//   thời hạn theo số ngày bảo hành của dịch vụ (chụp vào request.warranty_days lúc đặt), kèm ưu đãi miễn phí kiểm tra và
//   giảm giá linh kiện theo hạng của khách LÚC NGHIỆM THU. Cùng ngày bắt đầu với giai đoạn 1,
//   hết hạn = ngày bắt đầu + max(3 ngày tái khám, số ngày bảo hành dịch vụ) -> nối tiếp ngay sau giai đoạn 1.
// PENDING: chưa nghiệm thu PASSED (hoặc đang là ngày nghiệm thu); EXPIRED: hết cả hai giai đoạn -> đặt đơn mới.
// Giai đoạn tính lúc đọc theo ngày VN (không lưu cột -> không cần job đổi trạng thái sang ngày thứ 4).
export const WARRANTY_PHASES = Object.freeze({
  PENDING: 'PENDING', FREE: 'FREE_WARRANTY', SUPPORT: 'MEMBERSHIP_SUPPORT', EXPIRED: 'EXPIRED',
});
// Loại đơn sinh ra khi khách / văn phòng gửi yêu cầu (service_request.warranty_kind):
// gửi trong giai đoạn 1 -> REWORK_FREE (tái sửa chữa miễn phí 0đ); giai đoạn 2 -> FOLLOW_UP_INSPECTION (bảo hành dịch vụ: miễn phí kiểm tra, sửa/thay linh kiện thì báo giá).
export const WARRANTY_KINDS = Object.freeze({ REWORK_FREE: 'REWORK_FREE', FOLLOW_UP_INSPECTION: 'FOLLOW_UP_INSPECTION' });
// Nút app / web nên hiện theo giai đoạn (tài liệu mục 2.3).
const ALLOWED_ACTIONS = Object.freeze({
  PENDING: null, FREE_WARRANTY: 'CLAIM_FREE_REWORK', MEMBERSHIP_SUPPORT: 'CLAIM_MEMBER_INSPECTION', EXPIRED: 'BOOK_NEW_REQUEST',
});
// Đơn đã đóng mà không có hạn nào (đơn cũ trước 26/11 không có bảo hành, đơn đã hủy) -> EXPIRED thay vì chờ mãi.
const isClosed = (status) => status === 'COMPLETED' || String(status ?? '').startsWith('CANCELLED');

// Giai đoạn 2 (Bảo hành dịch vụ) khi nghiệm thu PASSED: CHỈ đơn có dịch vụ được bảo hành (request.warranty_days > 0) mới có;
// dịch vụ không bảo hành (vệ sinh, bơm ga...) thì CHỈ có 3 ngày Giai đoạn 1 và KHÔNG có Giai đoạn 2 (trả null).
// Thời hạn Giai đoạn 2 = số ngày bảo hành dịch vụ (request.warranty_days), đồng thời chụp hạng thành viên lúc nghiệm thu
// để giảm % linh kiện. Ngày bắt đầu dùng chung với giai đoạn 1.
export function membershipSupportOnAcceptance(request, { outcome, acceptedAt = new Date(), lifetimePoints = 0 } = {}) {
  if (outcome !== 'PASSED' || request?.request_type !== 'STANDARD' || request?.membership_support_end_date) return null;
  const supportDays = Number(request.warranty_days);
  if (!(supportDays > 0)) return null;
  const tier = tierForPoints(lifetimePoints);
  const start = request.warranty_start_date ? ymdOf(request.warranty_start_date) : warrantyStartYmd(acceptedAt);
  return {
    membership_tier_code: tier.tier_code,
    membership_support_days: supportDays,
    membership_support_end_date: addDaysYmd(start, Math.max(REWORK_FREE_DAYS, supportDays)),
  };
}

// Dịch vụ của đơn được bảo hành (giai đoạn 1 và 2): chỉ dòng có dịch vụ đang có số ngày bảo hành; dịch vụ không bảo hành
// thì bỏ. daysByServiceId: Map service_id -> warranty_days. Không còn dòng nào (danh mục đã đổi sau khi đặt) -> giữ cả
// đơn để đơn bảo hành không rỗng.
export function warrantiedItems(items = [], daysByServiceId = new Map()) {
  const kept = items.filter((it) => Number(daysByServiceId.get(String(it.service_id))) > 0);
  return kept.length ? kept : items;
}

// Các cột ghi vào đơn khi nghiệm thu: service = ngày giai đoạn 1 (null nếu dịch vụ không bảo hành / đã có),
// support = giai đoạn 2; fields = gộp cả hai để ghi một lần (null = không ghi gì). Dùng ở office-records và payOS tự nghiệm thu.
export function warrantyFieldsOnAcceptance(request, options = {}) {
  const service = warrantyOnAcceptance(request, options);
  const support = membershipSupportOnAcceptance(request, options);
  return { service, support, fields: service || support ? { ...service, ...support } : null };
}

// Các mốc của thẻ 2 giai đoạn (ngày VN 'YYYY-MM-DD') và giai đoạn hiện tại.
// Ngày bắt đầu: của giai đoạn 1 (tái khám 3 ngày); đơn cũ chỉ có giai đoạn 2 thì suy từ giai đoạn 2 (hết hạn − số ngày).
export function warrantyPhases(request, now = new Date()) {
  const free = warrantyWindow(request);
  const freeEnd = free.state === 'STARTED' ? free.endYmd : null;
  const freeDays = free.days ?? null;
  const supportEnd = request.membership_support_end_date ? ymdOf(request.membership_support_end_date) : null;
  const supportDays = Number(request.membership_support_days) > 0 ? Number(request.membership_support_days) : null;
  let startYmd = null;
  if (free.state === 'STARTED') startYmd = free.startYmd;
  else if (supportEnd) startYmd = addDaysYmd(supportEnd, -(supportDays ?? 0));
  const today = vnYmd(now);

  let phase;
  if (!startYmd) phase = isClosed(request.request_status) ? WARRANTY_PHASES.EXPIRED : WARRANTY_PHASES.PENDING;
  else if (today < startYmd) phase = WARRANTY_PHASES.PENDING;
  else if (freeEnd && today <= freeEnd) phase = WARRANTY_PHASES.FREE;
  else if (supportEnd && today <= supportEnd) phase = WARRANTY_PHASES.SUPPORT;
  else phase = WARRANTY_PHASES.EXPIRED;
  return { phase, today, startYmd, freeDays, freeEnd, supportDays, supportEnd };
}

// "80.000đ" (phí kiểm tra hiển thị trong quyền lợi giai đoạn 2).
const vnd = (amount) => `${Number(amount || 0).toLocaleString('vi-VN')}đ`;

// Phần 2 giai đoạn của thẻ bảo hành (tài liệu mục 2.3): current_phase, phase_1, phase_2, allowed_action.
// remaining_days: số ngày còn lại tới hạn của giai đoạn đó (0 khi đã qua; null khi chưa bắt đầu).
function phaseCard(request, p, inspectionFee) {
  const remaining = (endYmd) => (p.startYmd && p.today >= p.startYmd ? Math.max(0, diffDaysYmd(p.today, endYmd)) : null);
  const tier = tierByCode(request.membership_tier_code);
  const discount = Number(tier?.part_discount_percent) || 0;
  return {
    current_phase: p.phase,
    phase_1: p.freeDays ? {
      title: 'Tái khám / tái sửa chữa miễn phí 100%',
      warranty_days: p.freeDays,
      starts_at: p.freeEnd ? p.startYmd : null,
      expires_at: p.freeEnd,
      remaining_days: p.freeEnd ? remaining(p.freeEnd) : null,
      is_active: p.phase === WARRANTY_PHASES.FREE,
    } : null,
    phase_2: p.supportEnd ? {
      title: `Bảo hành dịch vụ${tier?.tier_name ? ` · Hạng ${tier.tier_name}` : ''}`,
      tier_code: request.membership_tier_code ?? null,
      tier_name: tier?.tier_name ?? null,
      support_days: p.supportDays,
      // Nối tiếp ngay sau giai đoạn 1.
      starts_at: p.freeEnd ? addDaysYmd(p.freeEnd, 1) : p.startYmd,
      expires_at: p.supportEnd,
      remaining_days: remaining(p.supportEnd),
      is_active: p.phase === WARRANTY_PHASES.SUPPORT,
      part_discount_percent: discount,
      benefits: [
        // Phí kiểm tra lấy từ cấu hình INSPECTION_FEE_VND; chưa đặt (0đ) thì không ghi "trị giá".
        Number(inspectionFee) > 0
          ? `Miễn phí 100% phí kiểm tra tại nhà (trị giá ${vnd(inspectionFee)})`
          : 'Miễn phí 100% phí kiểm tra tại nhà',
        ...(discount > 0 ? [`Giảm ${discount}% phí linh kiện phát sinh nếu có thay mới`] : []),
      ],
    } : null,
    allowed_action: ALLOWED_ACTIONS[p.phase],
  };
}

// Thẻ bảo hành điện tử của một đơn thường. null khi không phải đơn thường HOẶC đơn không có dịch vụ bảo hành
// (đặc tả 01/12/2026: đơn vệ sinh / bơm ga... trả warranty = null, kể cả đơn cũ đã lỡ ghi ngày giai đoạn 1).
// Các trường chính (warranty_days, starts_at, expires_at, remaining_days, status, terms) là của BẢO HÀNH DỊCH VỤ
// (số ngày theo dịch vụ, bắt đầu ngày nghiệm thu); giữ thêm current_phase, phase_1, phase_2, allowed_action cho app / web hiện tại.
// status: NONE (chưa nghiệm thu PASSED) | VALID | EXPIRING_SOON | OUT_OF_WARRANTY; ngày tính theo giờ Việt Nam.
export function warrantyInfo(request, now = new Date(), { inspectionFee = env.INSPECTION_FEE_VND } = {}) {
  if (!request || request.request_type !== 'STANDARD' || !hasServiceWarranty(request)) return null;
  const p = warrantyPhases(request, now);
  return { ...serviceWarrantyCard(request, p, now), ...phaseCard(request, p, inspectionFee) };
}

// Phần chính của thẻ: bảo hành dịch vụ. Hết hạn = cột giai đoạn 2 (đơn nghiệm thu từ 26/11) hoặc bắt đầu + số ngày (đơn cũ).
function serviceWarrantyCard(request, p, now) {
  const code = warrantyCodeOf(request.request_code);
  const days = Number(request.membership_support_days) > 0 ? Number(request.membership_support_days) : Number(request.warranty_days);
  if (!p.startYmd) {
    return { warranty_code: code, warranty_days: days, starts_at: null, expires_at: null, remaining_days: null, status: 'NONE', terms: null };
  }
  const startsAt = p.startYmd;
  const expiresAt = p.supportEnd ?? addDaysYmd(startsAt, days);
  const terms = `Bảo hành dịch vụ ${days} ngày.`;
  // Ngày bắt đầu còn ở tương lai (dữ liệu nghiệm thu trước 01/12/2026, khi còn bắt đầu từ hôm sau): vẫn là NONE.
  if (vnYmd(now) < startsAt) {
    return { warranty_code: code, warranty_days: days, starts_at: startsAt, expires_at: expiresAt, remaining_days: null, status: 'NONE', terms };
  }
  const remaining = diffDaysYmd(vnYmd(now), expiresAt);
  const status = remaining < 0 ? 'OUT_OF_WARRANTY' : remaining <= EXPIRING_SOON_DAYS ? 'EXPIRING_SOON' : 'VALID';
  return { warranty_code: code, warranty_days: days, starts_at: startsAt, expires_at: expiresAt, remaining_days: remaining, status, terms };
}

// Các ca 2 tiếng (giờ VN) khách được chọn khi đặt lịch bảo hành; id là chuỗi app gửi lên trong time_slot.
export const WORKING_SLOTS = Object.freeze([
  { id: '08h00 - 10h00', startHour: 8, endHour: 10 },
  { id: '10h00 - 12h00', startHour: 10, endHour: 12 },
  { id: '12h00 - 14h00', startHour: 12, endHour: 14 },
  { id: '14h00 - 16h00', startHour: 14, endHour: 16 },
  { id: '16h00 - 18h00', startHour: 16, endHour: 18 },
  { id: '18h00 - 20h00', startHour: 18, endHour: 20 },
]);

// Danh sách chỉ gồm id các ca (vd. '08h00 - 10h00'), dùng kiểm tra time_slot app gửi có hợp lệ không.
export const WORKING_SLOT_IDS = WORKING_SLOTS.map((s) => s.id);
// Đặt ca trong hôm nay phải trước giờ bắt đầu ca ít nhất 30 phút (để thợ kịp chuẩn bị).
export const LEAD_TIME_MINUTES = 30;
// Ngày cuối bảo hành chỉ nhận ca bắt đầu trước 18h00.
export const FINAL_DAY_CUTOFF_HOUR = 18;
// Chỉ cho đặt lịch bảo hành trước tối đa 7 ngày.
export const MAX_BOOK_AHEAD_DAYS = 7;
// Số hotline hiện cho khách khi không tự đặt bảo hành được nữa.
export const WARRANTY_SUPPORT_HOTLINE = '1900 232 461';
// Trạng thái đơn gốc được coi là đã xong để xét bảo hành.
export const DONE_WARRANTY_STATUSES = ['COMPLETED', 'READY_FOR_ACCEPTANCE'];

// Chuyển mốc UTC sang giờ Việt Nam (+07:00) để tách ngày YYYY-MM-DD và số phút trong ngày.
export function toVnClock(date = new Date()) {
  const { ymd, hour, minute } = vnParts(date);
  return { ymd, minutes: hour * 60 + minute, hour: hour + minute / 60 };
}

// Chuyển (YYYY-MM-DD, '16h00 - 18h00') theo giờ VN sang Date UTC để lưu service_request & repair_visit.
export function parseSlotRangeUtc(dateYmd, slotId) {
  const slot = WORKING_SLOTS.find((s) => s.id === slotId);
  if (!slot) return null;
  const pad = (h) => String(h).padStart(2, '0');
  return {
    scheduled_start: new Date(`${dateYmd}T${pad(slot.startHour)}:00:00+07:00`),
    scheduled_end: new Date(`${dateYmd}T${pad(slot.endHour)}:00:00+07:00`),
  };
}

// Các ca còn đặt được trong một ngày (giờ VN): ngày đã qua -> rỗng, ngày sau -> đủ ca,
// hôm nay -> chỉ ca bắt đầu sau giờ hiện tại ít nhất LEAD_TIME_MINUTES phút.
export function availableSlotsForDate(dateYmd, now = new Date()) {
  const vn = toVnClock(now);
  if (dateYmd < vn.ymd) return [];
  if (dateYmd > vn.ymd) return WORKING_SLOTS.map((s) => s.id);
  return WORKING_SLOTS
    .filter((s) => s.startHour * 60 >= vn.minutes + LEAD_TIME_MINUTES)
    .map((s) => s.id);
}

// Ca đặt được cho một ngày khi đặt lịch BẢO HÀNH (khớp app: utils/warrantyPolicy.getSlotsForDate):
// như ngày thường (bỏ ca đã qua / sát giờ), không quá ngày hết hạn, và RIÊNG ngày hết hạn bảo hành
// (dù đặt trong ngày hay đặt trước) chỉ nhận ca BẮT ĐẦU trước 18h00 -> bỏ ca 18h00 - 20h00.
export function warrantySlotsForDate(dateYmd, endYmd, now = new Date()) {
  if (endYmd && dateYmd > endYmd) return [];
  const slots = availableSlotsForDate(dateYmd, now);
  if (dateYmd !== endYmd) return slots;
  return slots.filter((id) => WORKING_SLOTS.find((s) => s.id === id).startHour < FINAL_DAY_CUTOFF_HOUR);
}

// Xét đơn gốc có được gửi yêu cầu bảo hành không và trả các ngày/ca được chọn (tối đa 7 ngày tới, không quá ngày hết hạn).
// Lần lượt chặn: đơn bảo hành, đơn chưa xong, đang có đơn bảo hành mở, không có bảo hành, chưa nghiệm thu PASSED,
// đã hết hạn, ngày cuối sau 18h00 / hết ca. Lưu ý: trả { eligible: false, reason_code } chứ không ném lỗi.
// Bảo hành 2 giai đoạn: hết giai đoạn 1 mà còn giai đoạn 2 vẫn gửi được (warranty_kind = FOLLOW_UP_INSPECTION, ngày chọn
// tới hết giai đoạn 2); "đã hết hạn" / "ngày cuối" tính theo giai đoạn cuối cùng còn lại.
export function evaluateWarrantyEligibility(original, { openWarranty = null, now = new Date() } = {}) {
  const base = { request_id: Number(original.request_id) };
  if (original.request_type === 'WARRANTY') {
    return { ...base, eligible: false, reason_code: 'NOT_WARRANTABLE', message: 'This is a warranty request; request warranty on the original request.' };
  }
  // Đơn không có dịch vụ bảo hành (vệ sinh, bơm ga...): không có thẻ BH- để gửi; trong 72 giờ sau khi xong khách gọi hotline,
  // văn phòng tạo đơn khắc phục KP- miễn phí (đặc tả 01/12/2026).
  if (!hasServiceWarranty(original)) {
    return { ...base, eligible: false, reason_code: 'NO_WARRANTY',
      message: 'This request has no service warranty. Within 72 hours after completion, call the hotline for a free rework.' };
  }
  if (!DONE_WARRANTY_STATUSES.includes(original.request_status)) {
    return { ...base, eligible: false, reason_code: 'WARRANTY_NOT_STARTED', message: 'Warranty only starts once the request is completed.' };
  }
  if (openWarranty) {
    return {
      ...base,
      eligible: false,
      reason_code: 'WARRANTY_ALREADY_OPEN',
      message: `Warranty request ${openWarranty.request_code} is already in progress.`,
      open_request_id: String(openWarranty.request_id),
      open_request_code: openWarranty.request_code,
    };
  }

  const completedAt = [...(original.status_history || [])].reverse().find((h) => DONE_WARRANTY_STATUSES.includes(h.new_status))?.changed_at;
  const p = warrantyPhases(original, now);
  if (!p.startYmd) {
    return { ...base, eligible: false, reason_code: 'WARRANTY_NOT_STARTED', message: 'Warranty starts once the acceptance record is passed.' };
  }

  const startYmd = p.startYmd;
  const startDate = new Date(`${startYmd}T00:00:00+07:00`);
  const vn = toVnClock(now);
  // Trường thêm cho bảo hành 2 giai đoạn (app hiện hộp thoại theo giai đoạn / loại đơn sẽ tạo).
  const phases = { current_phase: p.phase, free_warranty_end_date: p.freeEnd, membership_support_end_date: p.supportEnd };

  if (vn.ymd < startYmd) {
    return { ...base, eligible: false, reason_code: 'WARRANTY_NOT_STARTED', message: `Warranty starts on ${startYmd}.`,
      warranty_start_date: startYmd, ...phases };
  }

  // Cửa sổ gửi yêu cầu: còn giai đoạn 1 -> khắc phục miễn phí (REWORK_FREE); hết giai đoạn 1 (hoặc ngày cuối giai đoạn 1
  // đã hết ca kịp đặt) -> kiểm tra hỗ trợ thành viên (FOLLOW_UP_INSPECTION) tới hết giai đoạn 2.
  const windows = [];
  if (p.freeEnd && vn.ymd <= p.freeEnd) windows.push({ kind: WARRANTY_KINDS.REWORK_FREE, endYmd: p.freeEnd, days: p.freeDays });
  if (p.supportEnd && vn.ymd <= p.supportEnd && !(p.freeEnd && p.supportEnd <= p.freeEnd)) {
    windows.push({ kind: WARRANTY_KINDS.FOLLOW_UP_INSPECTION, endYmd: p.supportEnd, days: p.supportDays });
  }
  const pastCutoff = vn.minutes >= FINAL_DAY_CUTOFF_HOUR * 60;
  // Ngày cuối của cửa sổ: sau 18h00, hoặc không còn ca nào kịp bắt đầu trước 18h00 -> cửa sổ đó không đặt được nữa.
  const closedToday = (w) => vn.ymd === w.endYmd && (pastCutoff || warrantySlotsForDate(vn.ymd, w.endYmd, now).length === 0);
  const claim = windows.find((w) => !closedToday(w));
  const shown = claim ?? windows[windows.length - 1];
  const endYmd = shown?.endYmd ?? [p.freeEnd, p.supportEnd].filter(Boolean).sort().pop();
  const days = shown?.days ?? diffDaysYmd(startYmd, endYmd);
  const untilUtc = new Date(`${endYmd}T23:59:59+07:00`);

  if (!windows.length) {
    return {
      ...base,
      eligible: false,
      reason_code: 'WARRANTY_EXPIRED',
      message: `The ${days}-day warranty of this request has expired.`,
      warranty_days: days,
      completed_at: completedAt ? new Date(completedAt).toISOString() : startDate.toISOString(),
      warranty_end_date: endYmd,
      server_today: vn.ymd,
      days_remaining: 0,
      ...phases,
      untilUtc,
    };
  }

  const isFinalDay = vn.ymd === endYmd;
  const daysRemaining = isFinalDay ? 1 : diffDaysYmd(vn.ymd, endYmd) + 1;
  // Ca còn đặt được hôm nay (đã áp luật ngày cuối nếu hôm nay là ngày hết hạn).
  const slotsToday = warrantySlotsForDate(vn.ymd, endYmd, now);

  // Ngày cuối của cửa sổ cuối cùng: sau 18h00, hoặc trước 18h00 nhưng không còn ca nào kịp bắt đầu trước 18h00 (cần báo
  // trước 30 phút) -> không đặt được nữa (app hiện màn hình hết hạn + hotline + voucher giữ chân, giống nhau ở cả 2 trường hợp).
  if (!claim) {
    return {
      ...base,
      eligible: false,
      reason_code: 'WARRANTY_FINAL_DAY_CUTOFF',
      message: pastCutoff
        ? 'Hôm nay là ngày cuối cùng của thời hạn bảo hành và đã quá giờ làm việc khả dụng của kỹ thuật viên (sau 18h00).'
        : 'Hôm nay là ngày cuối cùng của thời hạn bảo hành và không còn ca kiểm tra nào kịp bắt đầu trước 18h00.',
      warranty_days: days,
      completed_at: completedAt ? new Date(completedAt).toISOString() : startDate.toISOString(),
      warranty_end_date: endYmd,
      server_today: vn.ymd,
      server_time: now.toISOString(),
      days_remaining: 1,
      is_final_day: true,
      support_hotline: WARRANTY_SUPPORT_HOTLINE,
      retention_voucher: {
        code: 'TRIAN15',
        discount_percent: 15,
        title: 'Ưu đãi 15% kiểm tra & sửa chữa thiết bị',
      },
      ...phases,
      untilUtc,
    };
  }

  const maxDate = (() => {
    const plus7 = addDaysYmd(vn.ymd, MAX_BOOK_AHEAD_DAYS);
    return plus7 < endYmd ? plus7 : endYmd;
  })();
  // Chỉ liệt kê ngày còn ít nhất 1 ca đặt được (cùng hàm kiểm tra lúc POST /warranty).
  const availableDates = [];
  for (let cur = vn.ymd; cur <= (isFinalDay ? vn.ymd : maxDate); cur = addDaysYmd(cur, 1)) {
    if (warrantySlotsForDate(cur, endYmd, now).length > 0) availableDates.push(cur);
  }

  return {
    ...base,
    eligible: true,
    warranty_days: days,
    completed_at: completedAt ? new Date(completedAt).toISOString() : startDate.toISOString(),
    warranty_end_date: endYmd,
    server_today: vn.ymd,
    days_remaining: daysRemaining,
    is_final_day: isFinalDay,
    ...(isFinalDay ? { notice: 'Hôm nay là ngày cuối cùng của thời hạn bảo hành. Bạn chỉ có thể đặt lịch kiểm tra trong hôm nay.' } : {}),
    max_selectable_date: isFinalDay ? vn.ymd : maxDate,
    available_dates: availableDates,
    available_slots_today: slotsToday,
    all_slots: WORKING_SLOT_IDS,
    // Loại đơn sẽ tạo khi gửi: REWORK_FREE (khắc phục miễn phí) | FOLLOW_UP_INSPECTION (kiểm tra hỗ trợ thành viên).
    warranty_kind: claim.kind,
    ...phases,
    untilUtc,
  };
}
