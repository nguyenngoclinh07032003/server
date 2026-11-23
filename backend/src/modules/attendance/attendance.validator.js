import { z } from 'zod';
import { ATTENDANCE_POLICY } from './attendance.policy.js';

// Hợp đồng FE: docs/PROMPT_FE_CHAM_CONG_LUONG_V2.md mục 5 (tên trường camelCase như VietHaShop).
// Các schema nền dùng chung: idText (URL), id (JSON), day (YYYY-MM-DD), clock (HH:mm 24h), text (cắt trắng), money (>=0, tối đa 2 chữ số thập phân).
const idText = z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.');
// ID trong body: nhận số hoặc chuỗi số, luôn chuyển về chuỗi.
const id = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), idText]).transform(String);
const day = z.string().date('Date must be in YYYY-MM-DD format.');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be in HH:mm format (24h).');
const text = (min, max) => z.string().trim().min(min).max(max);
const money = z.number().min(0).max(9_999_999_999.99)
  .refine((v) => Math.round(v * 100) === v * 100, 'At most 2 decimal places.');

// idParams / entryParams: kiểm tra tham số :id và :entryId trên URL.
export const idParams = z.object({ id: idText });
export const entryParams = z.object({ id: idText, entryId: idText });

// ------------------------------------------------------------------ ca
// Tạo ca: mã tự viết hoa; giờ kết thúc nhỏ hơn giờ bắt đầu = ca qua đêm.
export const shiftCreateSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,5}$/, 'Code must be 1-5 uppercase letters or digits.'),
  name: text(1, 50),
  startTime: clock,
  endTime: clock,
  sortOrder: z.number().int().min(0).max(1_000_000).optional(),
  isActive: z.boolean().optional(),
}).strict().refine((d) => d.startTime !== d.endTime, { path: ['endTime'], message: 'endTime must differ from startTime.' });

// Sửa ca một phần (giờ bắt đầu khác giờ kết thúc do service kiểm tra sau khi ghép với dữ liệu cũ).
export const shiftUpdateSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,5}$/, 'Code must be 1-5 uppercase letters or digits.').optional(),
  name: text(1, 50).optional(),
  startTime: clock.optional(),
  endTime: clock.optional(),
  sortOrder: z.number().int().min(0).max(1_000_000).optional(),
  isActive: z.boolean().optional(),
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update.' });

// ---------------------------------------------------------------- chấm
const exactlyOneShift = (d) => (d.shiftId === undefined) !== (d.technicianShiftId === undefined);
const oneShiftIssue = { path: ['shiftId'], message: 'Provide exactly one of shiftId or technicianShiftId.' };

// Tự vào ca: chọn đúng một trong ca văn phòng (shiftId) hoặc ca thợ (technicianShiftId), kèm GPS.
export const checkInSchema = z.object({
  shiftId: id.optional(),
  technicianShiftId: id.optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).max(100_000).optional(),
  note: text(3, 500).optional(),
}).strict().refine(exactlyOneShift, oneShiftIssue);

export const shiftOptionsQuerySchema = z.object({ userId: idText, workDate: day }).strict();

// Văn phòng ghi nhận hộ: 1..maxShiftsPerDay ca trong ngày, không lặp ca.
export const recordSchema = z.object({
  userId: id,
  workDate: day,
  shiftIds: z.array(id).max(ATTENDANCE_POLICY.maxShiftsPerDay).optional(),
  technicianShiftIds: z.array(id).max(ATTENDANCE_POLICY.maxShiftsPerDay).optional(),
  note: text(1, 500).optional(),
}).strict().superRefine((d, ctx) => {
  const total = (d.shiftIds?.length ?? 0) + (d.technicianShiftIds?.length ?? 0);
  if (total < 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shiftIds'], message: 'Provide at least one shift.' });
  if (total > ATTENDANCE_POLICY.maxShiftsPerDay)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shiftIds'], message: `At most ${ATTENDANCE_POLICY.maxShiftsPerDay} shifts per day.` });
  for (const key of ['shiftIds', 'technicianShiftIds']) {
    if (d[key] && new Set(d[key]).size !== d[key].length)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Shifts must not repeat.' });
  }
});

// Sửa một ngày công: ngày nghỉ và/hoặc ghi chú (null = xóa ghi chú).
export const dayUpdateSchema = z.object({
  isDayOff: z.boolean().optional(),
  note: z.union([text(1, 500), z.null()]).optional(),
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update.' });

export const rejectSchema = z.object({ reason: text(1, 500) }).strict();

const monthYear = {
  month: z.coerce.number().int().min(1).max(12),
  year: z.coerce.number().int().min(2000).max(2100),
};
export const gridQuerySchema = z.object({ ...monthYear, userId: idText.optional() }).strict();
export const myGridQuerySchema = z.object(monthYear).strict();
export const pendingQuerySchema = z.object({ outsideOnly: z.enum(['true', 'false']).optional() }).strict();

// --------------------------------------------------- lịch ca NVVP + xin nghỉ
export const scheduleQuerySchema = z.object({ ...monthYear, userId: idText.optional() }).strict();
export const myScheduleQuerySchema = z.object(monthYear).strict();

// Quản lý ghi nghỉ cho một nhân viên: một ngày, một hoặc cả hai ca (S / C; bỏ trống = cả ngày), bắt buộc lý do.
export const leaveCreateSchema = z.object({
  userId: id,
  leaveDate: day,
  shiftCodes: z.array(z.enum(['S', 'C'])).min(1).max(2).optional(),
  reason: text(3, 500),
}).strict().refine((d) => !d.shiftCodes || new Set(d.shiftCodes).size === d.shiftCodes.length,
  { path: ['shiftCodes'], message: 'Shift codes must not repeat.' });

// Hủy lần nghỉ (nhân viên đi làm lại như lịch): bắt buộc lý do.
export const leaveCancelSchema = z.object({ reason: text(3, 500) }).strict();

export const leaveListQuerySchema = z.object({
  status: z.enum(['ACTIVE', 'CANCELLED']).optional(),
  month: monthYear.month.optional(),
  year: monthYear.year.optional(),
  userId: idText.optional(),
}).strict().refine((q) => (q.month === undefined) === (q.year === undefined), { path: ['month'], message: 'Provide both month and year.' });
export const myLeaveQuerySchema = z.object({ month: monthYear.month.optional(), year: monthYear.year.optional() }).strict()
  .refine((q) => (q.month === undefined) === (q.year === undefined), { path: ['month'], message: 'Provide both month and year.' });

// --------------------------------------------------------------- vi phạm
// Khi có cả from và to: to >= from và không quá maxRangeDays ngày.
const rangeRefine = (d, ctx) => {
  if (!d.from || !d.to) return;
  const days = (Date.parse(d.to) - Date.parse(d.from)) / 86_400_000;
  if (days < 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: '"to" must be on or after "from".' });
  else if (days > ATTENDANCE_POLICY.maxRangeDays)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: `The range must be at most ${ATTENDANCE_POLICY.maxRangeDays} days.` });
};
export const myViolationsQuerySchema = z.object({ from: day.optional(), to: day.optional() }).strict().superRefine(rangeRefine);
export const violationsQuerySchema = z.object({ from: day.optional(), to: day.optional(), userId: idText.optional() })
  .strict().superRefine(rangeRefine);

export const violationCreateSchema = z.object({
  userId: id,
  violationDate: day,
  fineAmount: money,
  description: text(1, 1000).optional(),
}).strict();

export const violationUpdateSchema = z.object({
  violationDate: day.optional(),
  fineAmount: money.optional(),
  description: z.union([text(1, 1000), z.null()]).optional(),
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update.' });

// --------------------------------------------------------------- kỳ công
const periodFields = {
  periodStart: day,
  periodEnd: day,
  minShiftsForBonus: z.number().int().min(0).max(1000),
  bonusAmount: money,
  maxErrorsForAllowance: z.number().int().min(0).max(1000),
  countSundayInBonus: z.boolean(),
  note: z.union([text(1, 500), z.null()]),
};
// Khi có cả hai ngày: periodEnd >= periodStart và kỳ không quá 62 ngày.
const periodRange = (d, ctx) => {
  if (!d.periodStart || !d.periodEnd) return;
  const days = (Date.parse(d.periodEnd) - Date.parse(d.periodStart)) / 86_400_000;
  if (days < 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['periodEnd'], message: 'periodEnd must be on or after periodStart.' });
  else if (days > 62) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['periodEnd'], message: 'A period must be at most 62 days.' });
};

export const periodCreateSchema = z.object({
  payMonth: z.number().int().min(1).max(12),
  payYear: z.number().int().min(2000).max(2100),
  ...periodFields,
  countSundayInBonus: periodFields.countSundayInBonus.default(true),
  note: periodFields.note.optional(),
}).strict().superRefine(periodRange);

// Tháng / năm của kỳ không đổi được.
export const periodUpdateSchema = z.object(periodFields).partial().strict()
  .refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update.' });

export const periodListQuerySchema = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }).strict();
