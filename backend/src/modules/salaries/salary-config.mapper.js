import { toId, toIsoTimestamp } from '../../shared/utils/format.js';

// Dạng dữ liệu theo frontend/src/pages/salaries/*/types.ts.
// Ghi đè riêng: tiền là chuỗi NUMERIC(12,2) ("200000.00"). Chính sách chức vụ: tiền là số.
// Tiền dạng chuỗi 2 số lẻ ("200000.00"); null giữ null.
const money = (value) => (value == null ? null : Number(value).toFixed(2));
// Tiền dạng số; null giữ null.
const amount = (value) => (value == null ? null : Number(value));

// Thông tin nhân viên gọn (tên, mã NV, chức vụ, còn hoạt động không).
export const toSalaryUser = (u) => ({
  id: toId(u.user_id),
  username: u.username,
  fullName: u.full_name ?? u.username,
  employeeCode: u.employee_code ?? null,
  positionName: u.position_name ?? null,
  isActive: u.account_status === 'ACTIVE',
});

// Người tạo dòng cấu hình; không có -> null.
const createdBy = (row) => (row.created_by == null ? null : {
  id: toId(row.created_by),
  username: row.created_by_username ?? null,
  fullName: row.created_by_full_name ?? row.created_by_username ?? null,
});

// Phần chung của các dòng ghi đè riêng; idColumn là tên cột khóa của từng bảng.
const base = (row, idColumn) => ({
  id: toId(row[idColumn]),
  effectiveDate: row.effective_ymd,
  note: row.note ?? null,
  createdAt: toIsoTimestamp(row.created_at),
  user: toSalaryUser(row),
  createdBy: createdBy(row),
});

// Đơn giá ca / phụ cấp / thưởng chuyên cần riêng của một nhân viên.
export const toShiftRate = (row) => ({ ...base(row, 'rate_id'), ratePerCa: money(row.rate_per_shift), dayType: row.day_type });
export const toAllowance = (row) => ({ ...base(row, 'allowance_id'), amount: money(row.amount) });
export const toAttendanceBonus = (row) => ({ ...base(row, 'bonus_id'), bonusAmount: money(row.bonus_amount) });

// Chính sách lương theo chức vụ (tiền dạng số).
export const toPositionPolicy = (p) => ({
  id: toId(p.policy_id),
  positionId: toId(p.position_id),
  weekdayRate: amount(p.weekday_rate),
  sundayRate: amount(p.sunday_rate),
  allowance: amount(p.allowance),
  attendanceBonus: amount(p.attendance_bonus),
  effectiveDate: p.effective_ymd,
  note: p.note ?? null,
  createdAt: toIsoTimestamp(p.created_at),
});

// Chức vụ gọn: ID, tên, vai trò.
export const toPosition = (p) => ({ id: toId(p.position_id), name: p.name, roleCode: p.role_code ?? null });
