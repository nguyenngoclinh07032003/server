import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { crossesMidnight, dayType, durationMinutes, hhmm } from './attendance.policy.js';

// Dạng dữ liệu trả FE: docs/PROMPT_FE_CHAM_CONG_LUONG_V2.md mục 5 (camelCase như VietHaShop).
// ID có thể null.
const optId = (value) => (value == null ? null : toId(value));
// Số có thể null (NUMERIC -> number).
const num = (value) => (value == null ? null : Number(value));

// Thông tin nhân viên gọn.
export const toUser = (u) => ({
  id: toId(u.user_id),
  fullName: u.full_name ?? u.username ?? null,
  employeeCode: u.employee_code ?? null,
  roleCode: u.role_code ?? null,
  positionName: u.position_name ?? null,
});

// Một ca trong danh mục ca văn phòng, kèm thời lượng và cờ qua đêm.
export const toShift = (s) => {
  const start = s.start_hhmm ?? hhmm(s.start_time);
  const end = s.end_hhmm ?? hhmm(s.end_time);
  return {
    id: toId(s.shift_id),
    code: s.shift_code,
    name: s.shift_name,
    startTime: start,
    endTime: end,
    durationMinutes: durationMinutes(start, end),
    crossesMidnight: crossesMidnight(start, end),
    sortOrder: Number(s.sort_order ?? 0),
    isActive: Boolean(s.is_active),
    attendanceCount: Number(s.attendance_count ?? 0),
  };
};

// Thông tin GPS lúc vào ca; chỉ có khi tự chấm (source 'self') và có tọa độ, còn lại null.
export const toCheckIn = (e) => (e.source === 'self' && e.check_in_latitude != null ? {
  latitude: num(e.check_in_latitude),
  longitude: num(e.check_in_longitude),
  accuracyM: num(e.check_in_accuracy_m),
  distanceM: num(e.check_in_distance_m),
  outsideOfficeArea: Boolean(e.outside_office_area),
  note: e.employee_note ?? null,
} : null);

// Một ca đã chấm trong ngày (ca văn phòng hoặc ca thợ).
export const toEntry = (e) => ({
  entryId: toId(e.entry_id),
  type: e.entry_type,
  shiftId: optId(e.shift_id),
  technicianShiftId: optId(e.technician_shift_id),
  shiftCode: e.shift_code,
  shiftName: e.shift_name,
  startTime: e.start_time,
  endTime: e.end_time,
  source: e.source,
  status: e.status,
  checkedInAt: toIsoTimestamp(e.checked_in_at),
  recordedBy: optId(e.recorded_by),
  approvedBy: optId(e.approved_by),
  approvedAt: toIsoTimestamp(e.approved_at),
  rejectReason: e.reject_reason ?? null,
  checkIn: toCheckIn(e),
});

/** Ghép các dòng (ngày + ca, LEFT JOIN) thành một dòng lưới của một người. */
export function toGridRow(user, rows) {
  const days = new Map();
  for (const r of rows) {
    if (!days.has(String(r.attendance_id))) {
      days.set(String(r.attendance_id), {
        attendanceId: toId(r.attendance_id), date: r.work_date, dayType: dayType(r.work_date),
        isDayOff: Boolean(r.is_day_off), isLocked: Boolean(r.is_locked), note: r.note ?? null, shifts: [],
      });
    }
    if (r.entry_id != null) days.get(String(r.attendance_id)).shifts.push(toEntry(r));
  }
  const list = [...days.values()];
  const count = (status) => list.reduce((n, d) => n + d.shifts.filter((s) => s.status === status).length, 0);
  return {
    user: toUser(user),
    days: list,
    summary: {
      approvedShifts: count('approved'),
      pendingShifts: count('pending'),
      rejectedShifts: count('rejected'),
      dayOffCount: list.filter((d) => d.isDayOff).length,
      workedDays: list.filter((d) => d.shifts.some((s) => s.status === 'approved')).length,
    },
  };
}

// Một ca đang chờ duyệt, kèm người chấm và thông tin ca.
export const toPending = (e) => ({
  attendanceId: toId(e.attendance_id),
  entryId: toId(e.entry_id),
  date: e.work_date,
  dayType: dayType(e.work_date),
  user: toUser(e),
  shift: { type: e.entry_type, shiftId: optId(e.shift_id), technicianShiftId: optId(e.technician_shift_id),
    code: e.shift_code, name: e.shift_name, startTime: e.start_time, endTime: e.end_time },
  source: e.source,
  checkedInAt: toIsoTimestamp(e.checked_in_at),
  checkIn: toCheckIn(e),
});

// Kỳ công (tháng / năm trả lương, khoảng ngày, điều kiện thưởng).
export const toPeriod = (p) => ({
  id: toId(p.period_id),
  payMonth: Number(p.pay_month),
  payYear: Number(p.pay_year),
  periodStart: p.period_start,
  periodEnd: p.period_end,
  minShiftsForBonus: Number(p.min_shifts_for_bonus),
  bonusAmount: Number(p.bonus_amount),
  maxErrorsForAllowance: Number(p.max_errors_for_allowance),
  countSundayInBonus: Boolean(p.count_sunday_in_bonus),
  note: p.note ?? null,
  // Số dòng bảng lương đã chốt của kỳ. Phần lương chưa làm -> luôn 0.
  payrollCount: 0,
});

// Một vi phạm, kèm nhân viên và người ghi nhận.
export const toViolation = (v) => ({
  id: toId(v.violation_id),
  date: v.violation_date,
  fineAmount: Number(v.fine_amount),
  description: v.description ?? null,
  createdAt: toIsoTimestamp(v.created_at),
  user: toUser(v),
  recordedBy: v.recorded_by == null ? null : { id: toId(v.recorded_by), fullName: v.recorder_name ?? v.recorder_username ?? null },
});

// Một lần nghỉ theo ca do quản lý ghi (kèm người và ca).
export const toLeave = (l) => ({
  leaveId: toId(l.leave_id),
  user: toUser(l),
  leaveDate: l.leave_date,
  shiftId: toId(l.shift_id),
  shiftCode: l.shift_code ?? null,
  shiftName: l.shift_name ?? null,
  startTime: l.start_hhmm ?? null,
  endTime: l.end_hhmm ?? null,
  reason: l.reason ?? null,
  status: l.status,
  isPaid: Boolean(l.is_paid),
  recordedBy: optId(l.recorded_by),
  createdAt: toIsoTimestamp(l.created_at),
  cancelledBy: optId(l.cancelled_by),
  cancelledAt: toIsoTimestamp(l.cancelled_at),
  cancelReason: l.cancel_reason ?? null,
});
