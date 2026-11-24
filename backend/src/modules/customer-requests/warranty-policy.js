import { addDaysYmd, diffDaysYmd, vnYmd, ymdOf } from '../../shared/utils/vn-date.js';

// Xuất lại 2 hàm ngày để nơi khác import chung từ file luật bảo hành này.
export { addDaysYmd, diffDaysYmd };

// Việt Nam nhanh hơn giờ UTC 7 tiếng; đổi ra mili-giây để cộng vào thời điểm.
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

// Thời hạn bảo hành (tài liệu E-Warranty 22/11/2026, nhóm chốt 22/11): số ngày theo dịch vụ; dịch vụ không đặt số ngày
// (vệ sinh, bơm ga...) thì không có bảo hành. Bắt đầu từ ngày sau ngày biên bản nghiệm thu PASSED (chốt 24/11); còn <= 7 ngày là "sắp hết hạn".
export const EXPIRING_SOON_DAYS = 7;

// Khoảng bảo hành của một đơn — một nguồn cho thẻ bảo hành (warrantyInfo) và quyền gửi bảo hành (evaluateWarrantyEligibility).
// state: NO_WARRANTY (không dịch vụ nào có bảo hành) | NOT_STARTED (chưa có biên bản PASSED) | STARTED (có ngày bắt đầu / hết hạn).
function warrantyWindow(request) {
  if (!request.warranty_start_date || !request.warranty_end_date) {
    const days = Number(request.warranty_days) > 0 ? Number(request.warranty_days) : null;
    return { state: days ? 'NOT_STARTED' : 'NO_WARRANTY', days };
  }
  const startYmd = ymdOf(request.warranty_start_date);
  const endYmd = ymdOf(request.warranty_end_date);
  return { state: 'STARTED', startYmd, endYmd, days: Number(request.warranty_days ?? diffDaysYmd(startYmd, endYmd)) };
}

// Số ngày bảo hành của đơn = số lớn nhất trong các dịch vụ có bảo hành; không dịch vụ nào có -> null (đơn không bảo hành).
export function warrantyDaysForServices(services) {
  const days = services.map((s) => Number(s.warranty_days)).filter((d) => d > 0);
  return days.length ? Math.max(...days) : null;
}

// Mã bảo hành điện tử = "BH-" + mã đơn gốc.
export const warrantyCodeOf = (requestCode) => `BH-${requestCode}`;

// Bảo hành (dịch vụ và linh kiện) hiệu lực từ ngày SAU ngày nghiệm thu PASSED, theo giờ VN (nhóm chốt 24/11/2026).
export const warrantyStartYmd = (acceptedAt = new Date()) => addDaysYmd(vnYmd(new Date(acceptedAt)), 1);

// Ngày bảo hành khi đơn được nghiệm thu đạt (PASSED). Dùng chung cho văn phòng lập biên bản (office-records) và
// nghiệm thu tự động khi khách trả đủ qua payOS (billing) để hai đường tính giống hệt nhau.
// Chỉ đơn thường có dịch vụ được bảo hành (warranty_days > 0) và chưa bắt đầu bảo hành; còn lại trả null.
// Bắt đầu = ngày sau ngày nghiệm thu (giờ VN, xem warrantyStartYmd); hết hạn = bắt đầu + số ngày chụp lúc đặt.
export function warrantyOnAcceptance(request, { outcome, acceptedAt = new Date() } = {}) {
  const days = Number(request?.warranty_days);
  if (outcome !== 'PASSED' || request?.request_type !== 'STANDARD' || request?.warranty_start_date || !(days > 0)) return null;
  const start = warrantyStartYmd(acceptedAt);
  return { warranty_start_date: start, warranty_end_date: addDaysYmd(start, days) };
}

// Thẻ bảo hành điện tử của một đơn thường (null nếu không phải đơn thường).
// status: NO_WARRANTY (dịch vụ trong đơn không có bảo hành) | NONE (có bảo hành, chưa nghiệm thu PASSED)
//       | VALID | EXPIRING_SOON | OUT_OF_WARRANTY; ngày tính theo giờ Việt Nam.
export function warrantyInfo(request, now = new Date()) {
  if (!request || request.request_type !== 'STANDARD') return null;
  const code = warrantyCodeOf(request.request_code);
  const window = warrantyWindow(request);
  if (window.state !== 'STARTED') {
    return { warranty_code: window.days ? code : null, warranty_days: window.days, starts_at: null, expires_at: null,
      remaining_days: null, status: window.days ? 'NONE' : 'NO_WARRANTY', terms: null };
  }
  const { startYmd: startsAt, endYmd: expiresAt, days } = window;
  // Đã nghiệm thu nhưng chưa tới ngày hiệu lực (chính ngày nghiệm thu): vẫn là NONE, kèm ngày bắt đầu / hết hạn.
  if (vnYmd(now) < startsAt) {
    return { warranty_code: code, warranty_days: days, starts_at: startsAt, expires_at: expiresAt, remaining_days: null,
      status: 'NONE', terms: null };
  }
  const remaining = diffDaysYmd(vnYmd(now), expiresAt);
  const status = remaining < 0 ? 'OUT_OF_WARRANTY' : remaining <= EXPIRING_SOON_DAYS ? 'EXPIRING_SOON' : 'VALID';
  return {
    warranty_code: code, warranty_days: days, starts_at: startsAt, expires_at: expiresAt, remaining_days: remaining, status,
    terms: `Bảo hành kỹ thuật ${days} ngày cho các hạng mục có bảo hành theo biên bản nghiệm thu.`,
  };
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
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  const ymd = vn.toISOString().slice(0, 10);
  const minutes = vn.getUTCHours() * 60 + vn.getUTCMinutes();
  return { ymd, minutes, hour: vn.getUTCHours() + vn.getUTCMinutes() / 60 };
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
export function evaluateWarrantyEligibility(original, { openWarranty = null, now = new Date() } = {}) {
  const base = { request_id: Number(original.request_id) };
  if (original.request_type === 'WARRANTY') {
    return { ...base, eligible: false, reason_code: 'NOT_WARRANTABLE', message: 'This is a warranty request; request warranty on the original request.' };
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
  // Bảo hành chỉ có khi đơn có dịch vụ được bảo hành và văn phòng đã lập biên bản nghiệm thu PASSED.
  const window = warrantyWindow(original);
  if (window.state === 'NO_WARRANTY') {
    return { ...base, eligible: false, reason_code: 'NO_WARRANTY', message: 'The services of this request do not include a warranty.' };
  }
  if (window.state === 'NOT_STARTED') {
    return { ...base, eligible: false, reason_code: 'WARRANTY_NOT_STARTED', message: 'Warranty starts once the acceptance record is passed.' };
  }

  const { startYmd, endYmd, days } = window;
  const startDate = new Date(`${startYmd}T00:00:00+07:00`);
  const untilUtc = new Date(`${endYmd}T23:59:59+07:00`);
  const vn = toVnClock(now);

  if (vn.ymd < startYmd) {
    return { ...base, eligible: false, reason_code: 'WARRANTY_NOT_STARTED', message: `Warranty starts on ${startYmd}.`,
      warranty_start_date: startYmd };
  }

  if (vn.ymd > endYmd) {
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
      untilUtc,
    };
  }

  const isFinalDay = vn.ymd === endYmd;
  const daysRemaining = isFinalDay ? 1 : diffDaysYmd(vn.ymd, endYmd) + 1;
  // Ca còn đặt được hôm nay (đã áp luật ngày cuối nếu hôm nay là ngày hết hạn).
  const slotsToday = warrantySlotsForDate(vn.ymd, endYmd, now);
  const pastCutoff = vn.minutes >= FINAL_DAY_CUTOFF_HOUR * 60;

  // Ngày cuối: sau 18h00, hoặc trước 18h00 nhưng không còn ca nào kịp bắt đầu trước 18h00 (cần báo trước 30 phút)
  // -> không đặt được nữa (app hiện màn hình hết hạn + hotline + voucher giữ chân, giống nhau ở cả 2 trường hợp).
  if (isFinalDay && (pastCutoff || slotsToday.length === 0)) {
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
    untilUtc,
  };
}
