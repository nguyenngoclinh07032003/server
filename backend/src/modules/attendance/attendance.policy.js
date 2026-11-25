import { distanceMeters } from '../../shared/utils/geo.js';
import { vnParts, vnYmd } from '../../shared/utils/vn-date.js';

/**
 * Quy tắc chấm công không đụng DB (test riêng được). Mô hình VietHaShop: chọn ca -> Vào ca (kèm GPS) -> duyệt từng ca.
 * Ngày / giờ ca hiểu theo giờ Việt Nam (+07:00, không có giờ mùa hè).
 */
export const ATTENDANCE_POLICY = Object.freeze({
  // Tối đa số ca trong một ngày của một người (VietHaShop: 6).
  maxShiftsPerDay: 6,
  // Sai số GPS tối đa được trừ khi xét bán kính văn phòng.
  accuracyCapM: 100,
  // Danh sách chờ duyệt tối đa một lần.
  pendingLimit: 500,
  // Xem vi phạm tối đa 366 ngày một lần.
  maxRangeDays: 366,
});

/**
 * Lịch ca NVVP (OFFICE_ROLES), nhóm chốt 23/11: 2 ca cố định trong danh mục (S sáng, C chiều), Thứ 2 – Thứ 7;
 * Chủ nhật + ngày lễ nghỉ. Mỗi tháng dương lịch 3 ca nghỉ có lương; quá thì vẫn cho nghỉ nhưng đánh dấu không lương
 * (chỉ đánh dấu, tiền lương do nhóm tự viết — AIAS mức 1). Ca thợ giữ nguyên (đăng ký ca thợ).
 */
export const OFFICE_SCHEDULE = Object.freeze({ shiftCodes: Object.freeze(['S', 'C']), paidLeavePerMonth: 3 });

/** Role phải chấm công. ADMIN không chấm công. */
export const CLOCKING_ROLES = Object.freeze(['MANAGER', 'OFFICE_STAFF', 'TECHNICIAN']);
/** Role chấm theo danh mục ca + vùng văn phòng. TECHNICIAN chấm theo lịch ca thợ. */
export const OFFICE_ROLES = Object.freeze(['MANAGER', 'OFFICE_STAFF']);

/** Ngày (YYYY-MM-DD) theo giờ VN của một thời điểm. */
export const vnDate = (at) => vnYmd(at);
/** Giờ 'HH:mm' theo giờ VN của một thời điểm. */
export const vnClock = (at) => {
  const { hour, minute } = vnParts(at);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};
/** Thứ ISO của ngày: 1 = Thứ 2 ... 7 = Chủ nhật. */
export const isoWeekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
/** Loại ngày tính lương: Chủ nhật hay ngày thường. */
export const dayType = (day) => (isoWeekday(day) === 7 ? 'sunday' : 'weekday');
/** TIME của Postgres ('08:00:00') -> 'HH:mm'. */
export const hhmm = (time) => String(time ?? '').slice(0, 5);

// 'HH:mm' (hoặc TIME) -> số phút tính từ 00:00.
const minutesOf = (time) => {
  const [h, m] = hhmm(time).split(':').map(Number);
  return h * 60 + m;
};
/** Ca qua đêm: giờ kết thúc nhỏ hơn giờ bắt đầu. */
export const crossesMidnight = (start, end) => minutesOf(end) < minutesOf(start);
/** Thời lượng ca (phút), tính cả ca qua đêm. */
export const durationMinutes = (start, end) => {
  const diff = minutesOf(end) - minutesOf(start);
  return diff > 0 ? diff : diff + 24 * 60;
};

/** Mã + tên chụp lại cho ca thợ (không nằm trong danh mục ca). */
export function technicianShiftLabel(startsAt, endsAt) {
  const start = vnClock(new Date(startsAt));
  const end = vnClock(new Date(endsAt));
  return { code: 'CT', name: `Ca thợ ${start}–${end}`, startTime: start, endTime: end };
}

/**
 * Vị trí so với văn phòng. Trừ sai số GPS (tối đa accuracyCapM) để không chặn oan người đứng sát mép vùng.
 * office = { latitude, longitude, radiusM } hoặc null khi chưa cấu hình (không xét vùng).
 */
export function officeGeofence(office, point, accuracyM = 0, cap = ATTENDANCE_POLICY.accuracyCapM) {
  if (!office) return { configured: false, inside: true, distanceM: null };
  const distanceM = Math.round(distanceMeters(office, point));
  const tolerance = Math.min(Math.max(Number(accuracyM) || 0, 0), cap);
  return { configured: true, inside: distanceM - tolerance <= office.radiusM, distanceM };
}

/** Khoảng ngày của lưới chấm công: theo kỳ công của tháng nếu có, không thì cả tháng dương lịch. */
export function gridRange(month, year, period) {
  if (period) return { from: period.period_start, to: period.period_end };
  const mm = String(month).padStart(2, '0');
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${year}-${mm}-01`, to: `${year}-${mm}-${String(last).padStart(2, '0')}` };
}

/** Tháng dương lịch chứa ngày `day` ('YYYY-MM-DD'): { from, to } — dùng đếm ca phép trong tháng. */
export function monthOf(day) {
  const [year, month] = day.split('-').map(Number);
  return gridRange(month, year, null);
}

/** Ca nghỉ thứ (paidUsed + 1) trong tháng có lương không: còn dưới hạn mức ca phép tháng. */
export const isPaidLeave = (paidUsed, policy = OFFICE_SCHEDULE) => paidUsed < policy.paidLeavePerMonth;

/**
 * Lịch ca NVVP trong [from, to] (giờ VN), tính theo luật, không đọc dữ liệu từng ngày:
 *  - Chủ nhật -> SUNDAY, ngày lễ -> HOLIDAY (không có ca); ngày khác -> mỗi ca S / C một dòng.
 *  - Trạng thái ca: WORK, hoặc quản lý đã ghi nghỉ: LEAVE_PAID / LEAVE_UNPAID.
 * shifts: ca S / C của danh mục; holidays: Map 'YYYY-MM-DD' -> tên; leaves: lần nghỉ đang hiệu lực (ACTIVE).
 */
export function buildOfficeSchedule({ from, to, shifts, holidays, leaves }) {
  const leaveOf = new Map(leaves.map((l) => [`${l.leave_date}|${l.shift_id}`, l]));
  const days = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    const weekday = isoWeekday(day);
    const holidayName = holidays.get(day) ?? null;
    const dayType = weekday === 7 ? 'SUNDAY' : holidayName ? 'HOLIDAY' : 'WORKDAY';
    days.push({
      date: day, weekday, dayType, holidayName,
      shifts: dayType !== 'WORKDAY' ? [] : shifts.map((s) => {
        const leave = leaveOf.get(`${day}|${s.shift_id}`);
        let status = 'WORK';
        if (leave) status = leave.is_paid ? 'LEAVE_PAID' : 'LEAVE_UNPAID';
        return { shiftId: s.shift_id, code: s.shift_code, name: s.shift_name, startTime: s.start_hhmm, endTime: s.end_hhmm,
          status, leaveId: leave?.leave_id ?? null };
      }),
    });
  }
  return days;
}
