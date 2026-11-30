import { z } from 'zod';
import { bodyId, idParam, isoDateTime, ymdDate } from '../../shared/utils/validation.js';

// Các schema cơ bản tái sử dụng: id (URL), bodyId (JSON, dùng chung), isoDateTime (ISO 8601), day (YYYY-MM-DD), reason (3..500 ký tự).
const id = idParam;
// Ngày theo giờ Việt Nam (+07:00).
const day = ymdDate;
const reason = z.string().trim().min(3, 'Lý do phải có ít nhất 3 ký tự.').max(500, 'Lý do tối đa 500 ký tự.');

// Một ca tối đa 24 giờ.
export const MAX_SHIFT_HOURS = 24;
// Xem danh sách ca tối đa 31 ngày một lần.
export const MAX_RANGE_DAYS = 31;

const status = z.enum(['AVAILABLE', 'UNAVAILABLE', 'CANCELLED']);
// Ràng buộc DB: ca không AVAILABLE phải có lý do.
const needsReason = (d) => !d.shift_status || d.shift_status === 'AVAILABLE' || Boolean(d.status_reason);
const reasonIssue = { message: 'Cần nhập lý do khi ca không ở trạng thái sẵn sàng (AVAILABLE).', path: ['status_reason'] };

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
  .refine((d) => Object.keys(d).length > 0, { message: 'Vui lòng cung cấp ít nhất một trường cần cập nhật.' })
  .refine(needsReason, reasonIssue);

// GET /office/shifts — from/to bắt buộc, to >= from, tối đa MAX_RANGE_DAYS ngày (tính cả hai đầu).
export const shiftListQuerySchema = z.object({
  from: day,
  to: day,
  technician_id: id.optional(),
  include_cancelled: z.enum(['true', 'false']).default('false'),
}).strict().superRefine((d, ctx) => {
  const days = (Date.parse(d.to) - Date.parse(d.from)) / 86_400_000;
  if (days < 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'Ngày kết thúc phải bằng hoặc sau ngày bắt đầu.' });
  else if (days >= MAX_RANGE_DAYS) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: `Khoảng thời gian tối đa ${MAX_RANGE_DAYS} ngày.` });
});

// Lịch theo ngày (SUC-038); bỏ trống date = hôm nay (giờ VN).
export const officeScheduleQuerySchema = z.object({ date: day.optional(), technician_id: id.optional() }).strict();
export const technicianScheduleQuerySchema = z.object({ date: day.optional() }).strict();
