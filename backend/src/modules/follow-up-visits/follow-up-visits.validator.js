import { z } from 'zod';

// Chuỗi ngày giờ ISO, có hoặc không có múi giờ.
const isoDateTime = z.string().datetime({ offset: true }).or(z.string().datetime());
// Id trong body: nhận số nguyên dương hoặc chuỗi số, luôn chuyển về chuỗi.
const bodyId = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string().regex(/^[1-9]\d{0,18}$/)])
  .transform(String);

// Khung giờ tái khám tối đa 12 giờ (như khung giờ hẹn của đơn).
export const MAX_WINDOW_MS = 12 * 3600 * 1000;

// Id đơn trên URL.
export const requestIdSchema = z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.') });

// Xếp lịch lượt tái khám (SUC-076, 078): bỏ trống technician_id = giao lại thợ đã làm lượt trước.
export const scheduleFollowUpSchema = z.object({
  scheduled_start: isoDateTime,
  scheduled_end: isoDateTime,
  technician_id: bodyId.optional(),
  note: z.string().trim().max(500, 'Note must be at most 500 characters.').optional().nullable(),
  // Văn phòng chủ động đặt vào Chủ nhật / ngày lễ (việc gấp); không gửi = bị chặn.
  allow_non_working_day: z.boolean().optional(),
}).strict();

// Đổi giờ / đổi thợ của lượt tái khám chưa bắt đầu (SUC-077); lý do ghi vào lịch sử đổi lịch.
export const rescheduleFollowUpSchema = z.object({
  scheduled_start: isoDateTime.optional(),
  scheduled_end: isoDateTime.optional(),
  technician_id: bodyId.optional(),
  reason: z.string().trim().min(5, 'Reason must be at least 5 characters.').max(500, 'Reason must be at most 500 characters.'),
  // Văn phòng chủ động đặt vào Chủ nhật / ngày lễ (việc gấp); không gửi = bị chặn.
  allow_non_working_day: z.boolean().optional(),
}).strict().refine((d) => d.scheduled_start || d.scheduled_end || d.technician_id,
  { message: 'Provide a new time or a technician.', path: ['scheduled_start'] });
