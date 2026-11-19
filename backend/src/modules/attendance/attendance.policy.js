import { distanceMeters } from '../../shared/utils/geo.js';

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

/** Role phải chấm công. ADMIN không chấm công. */
export const CLOCKING_ROLES = Object.freeze(['MANAGER', 'OFFICE_STAFF', 'TECHNICIAN']);
/** Role chấm theo danh mục ca + vùng văn phòng. TECHNICIAN chấm theo lịch ca thợ. */
export const OFFICE_ROLES = Object.freeze(['MANAGER', 'OFFICE_STAFF']);

const VN_OFFSET_MS = 7 * 3_600_000;

/** Ngày (YYYY-MM-DD) theo giờ VN của một thời điểm. */
export const vnDate = (at) => new Date(at.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
/** Giờ 'HH:mm' theo giờ VN của một thời điểm. */
export const vnClock = (at) => new Date(at.getTime() + VN_OFFSET_MS).toISOString().slice(11, 16);
/** Thứ ISO của ngày: 1 = Thứ 2 ... 7 = Chủ nhật. */
export const isoWeekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
/** Loại ngày tính lương: Chủ nhật hay ngày thường. */
export const dayType = (day) => (isoWeekday(day) === 7 ? 'sunday' : 'weekday');
/** TIME của Postgres ('08:00:00') -> 'HH:mm'. */
export const hhmm = (time) => String(time ?? '').slice(0, 5);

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
