import { z } from 'zod';
import { bodyId, isoDateTime } from '../../shared/utils/validation.js';
import { scheduleOverrideFields } from '../holidays/holidays.validator.js';


// Khung giờ tái khám tối đa 12 giờ (như khung giờ hẹn của đơn).
export const MAX_WINDOW_MS = 12 * 3600 * 1000;

// Xếp lịch lượt tái khám (SUC-076, 078): bỏ trống technician_id = giao lại thợ đã làm lượt trước.
export const scheduleFollowUpSchema = z.object({
  scheduled_start: isoDateTime,
  scheduled_end: isoDateTime,
  technician_id: bodyId.optional(),
  note: z.string().trim().max(500, 'Ghi chú tối đa 500 ký tự.').optional().nullable(),
  ...scheduleOverrideFields,
}).strict();

// Đổi giờ / đổi thợ của lượt tái khám chưa bắt đầu (SUC-077); lý do ghi vào lịch sử đổi lịch.
export const rescheduleFollowUpSchema = z.object({
  scheduled_start: isoDateTime.optional(),
  scheduled_end: isoDateTime.optional(),
  technician_id: bodyId.optional(),
  reason: z.string().trim().min(5, 'Lý do phải có ít nhất 5 ký tự.').max(500, 'Lý do tối đa 500 ký tự.'),
  ...scheduleOverrideFields,
}).strict().refine((d) => d.scheduled_start || d.scheduled_end || d.technician_id,
  { message: 'Vui lòng nhập giờ mới hoặc chọn thợ.', path: ['scheduled_start'] });
