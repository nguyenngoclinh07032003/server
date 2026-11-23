import { z } from 'zod';

// Các schema cơ bản tái sử dụng: id (URL), bodyId (JSON), isoDateTime (ISO 8601), day (YYYY-MM-DD), reason (3..500 ký tự).
const id = z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.');
// ID trong body: nhận số hoặc chuỗi số, luôn chuyển về chuỗi.
const bodyId = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), id]).transform(String);
// Thời điểm ISO; không ghi offset thì phải có đuôi Z (UTC).
const isoDateTime = z.string().datetime({ offset: true }).or(z.string().datetime());
// Ngày theo giờ Việt Nam (+07:00).
const day = z.string().date('Date must be in YYYY-MM-DD format.');
const reason = z.string().trim().min(3, 'Reason must be at least 3 characters.').max(500, 'Reason must be at most 500 characters.');

// Một ca tối đa 24 giờ.
export const MAX_SHIFT_HOURS = 24;
// Xem danh sách ca tối đa 31 ngày một lần.
export const MAX_RANGE_DAYS = 31;

const status = z.enum(['AVAILABLE', 'UNAVAILABLE', 'CANCELLED']);
// Ràng buộc DB: ca không AVAILABLE phải có lý do.
const needsReason = (d) => !d.shift_status || d.shift_status === 'AVAILABLE' || Boolean(d.status_reason);
const reasonIssue = { message: 'A reason is required when the shift is not AVAILABLE.', path: ['status_reason'] };

export const shiftParamsSchema = z.object({ id });

// POST /office/shifts — không tạo thẳng ca CANCELLED.
export const createShiftSchema = z.object({
  technician_id: bodyId,
  starts_at: isoDateTime,
  ends_at: isoDateTime,
  shift_status: status.exclude(['CANCELLED']).default('AVAILABLE'),
  status_reason: reason.optional().nullable(),
}).strict().refine(needsReason, reasonIssue);

// PATCH /office/shifts/:id — gửi ít nhất một trường.
export const updateShiftSchema = z.object({
  starts_at: isoDateTime.optional(),
  ends_at: isoDateTime.optional(),
  shift_status: status.optional(),
  status_reason: reason.optional().nullable(),
}).strict()
  .refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update.' })
  .refine(needsReason, reasonIssue);

// GET /office/shifts — from/to bắt buộc, to >= from, tối đa MAX_RANGE_DAYS ngày (tính cả hai đầu).
export const shiftListQuerySchema = z.object({
  from: day,
  to: day,
  technician_id: id.optional(),
  include_cancelled: z.enum(['true', 'false']).default('false'),
}).strict().superRefine((d, ctx) => {
  const days = (Date.parse(d.to) - Date.parse(d.from)) / 86_400_000;
  if (days < 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: '"to" must be on or after "from".' });
  else if (days >= MAX_RANGE_DAYS) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: `The range must be at most ${MAX_RANGE_DAYS} days.` });
});

// Lịch theo ngày (SUC-038); bỏ trống date = hôm nay (giờ VN).
export const officeScheduleQuerySchema = z.object({ date: day.optional(), technician_id: id.optional() }).strict();
export const technicianScheduleQuerySchema = z.object({ date: day.optional() }).strict();
