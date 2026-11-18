import { z } from 'zod';

const isoDateTime = z.string().datetime({ offset: true }).or(z.string().datetime());
const bodyId = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string().regex(/^[1-9]\d{0,18}$/)])
  .transform(String);

// Khung giờ tái khám tối đa 12 giờ (như khung giờ hẹn của đơn).
export const MAX_WINDOW_MS = 12 * 3600 * 1000;

export const requestIdSchema = z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.') });

// Xếp lịch lượt tái khám (SUC-076, 078): bỏ trống technician_id = giao lại thợ đã làm lượt trước.
export const scheduleFollowUpSchema = z.object({
  scheduled_start: isoDateTime,
  scheduled_end: isoDateTime,
  technician_id: bodyId.optional(),
  note: z.string().trim().max(500, 'Note must be at most 500 characters.').optional().nullable(),
}).strict();

// Đổi giờ / đổi thợ của lượt tái khám chưa bắt đầu (SUC-077); lý do ghi vào lịch sử đổi lịch.
export const rescheduleFollowUpSchema = z.object({
  scheduled_start: isoDateTime.optional(),
  scheduled_end: isoDateTime.optional(),
  technician_id: bodyId.optional(),
  reason: z.string().trim().min(5, 'Reason must be at least 5 characters.').max(500, 'Reason must be at most 500 characters.'),
}).strict().refine((d) => d.scheduled_start || d.scheduled_end || d.technician_id,
  { message: 'Provide a new time or a technician.', path: ['scheduled_start'] });
