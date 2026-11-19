import { tierForPoints } from '../../shared/constants/loyalty.js';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;

export const WORKING_SLOTS = Object.freeze([
  { id: '08h00 - 10h00', startHour: 8, endHour: 10 },
  { id: '10h00 - 12h00', startHour: 10, endHour: 12 },
  { id: '12h00 - 14h00', startHour: 12, endHour: 14 },
  { id: '14h00 - 16h00', startHour: 14, endHour: 16 },
  { id: '16h00 - 18h00', startHour: 16, endHour: 18 },
  { id: '18h00 - 20h00', startHour: 18, endHour: 20 },
]);

export const WORKING_SLOT_IDS = WORKING_SLOTS.map((s) => s.id);
export const LEAD_TIME_MINUTES = 30;
export const FINAL_DAY_CUTOFF_HOUR = 18;
export const MAX_BOOK_AHEAD_DAYS = 7;
export const WARRANTY_SUPPORT_HOTLINE = '1900 232 461';
export const DONE_WARRANTY_STATUSES = ['COMPLETED', 'READY_FOR_ACCEPTANCE'];

// Chuyển mốc UTC sang giờ Việt Nam (+07:00) để tách ngày YYYY-MM-DD và số phút trong ngày.
export function toVnClock(date = new Date()) {
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  const ymd = vn.toISOString().slice(0, 10);
  const minutes = vn.getUTCHours() * 60 + vn.getUTCMinutes();
  return { ymd, minutes, hour: vn.getUTCHours() + vn.getUTCMinutes() / 60 };
}

export function addDaysYmd(ymd, days) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function diffDaysYmd(fromYmd, toYmd) {
  const a = new Date(`${fromYmd}T00:00:00Z`).getTime();
  const b = new Date(`${toYmd}T00:00:00Z`).getTime();
  return Math.round((b - a) / DAY_MS);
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

// Tính ngày bắt đầu/hết hạn bảo hành, các ngày/ca hợp lệ và quy tắc biên ngày cuối (18h00 VN).
export function evaluateWarrantyEligibility(original, { openWarranty = null, customerLifetimePoints = 0, now = new Date() } = {}) {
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
  const startDate = original.warranty_start_date
    ? new Date(`${original.warranty_start_date}T00:00:00Z`)
    : (completedAt ? new Date(completedAt) : null);
  if (!startDate) {
    return { ...base, eligible: false, reason_code: 'WARRANTY_NOT_STARTED', message: 'The warranty start date of this request is unknown.' };
  }

  const days = Number(original.warranty_days ?? tierForPoints(customerLifetimePoints ?? 0).warranty_days);
  const startYmd = original.warranty_start_date || toVnClock(startDate).ymd;
  const endYmd = original.warranty_end_date || addDaysYmd(startYmd, days);
  const untilUtc = original.warranty_end_date
    ? new Date(`${original.warranty_end_date}T23:59:59+07:00`)
    : new Date(startDate.getTime() + days * 86400000);
  const vn = toVnClock(now);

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
