import { z } from 'zod';

const id = z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.');
const bodyId = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,18}$/)])
  .transform(String);
const note = z.string().trim().max(1000, 'Note must be at most 1000 characters.');

export const handoverParamsSchema = z.object({ id });

// Thợ nộp tiền mặt đã thu: chọn các khoản (payment_id) trong danh sách "chưa bàn giao".
export const submitHandoverSchema = z.object({
  payment_ids: z.array(bodyId, { required_error: 'payment_ids is required.' })
    .min(1, 'Select at least one payment.').max(100, 'At most 100 payments per handover.')
    .refine((ids) => new Set(ids).size === ids.length, 'payment_ids must not contain duplicates.'),
  notes: note.optional().nullable(),
}).strict();

export const confirmHandoverSchema = z.object({ note: note.optional().nullable() }).strict();
export const rejectHandoverSchema = z.object({
  reason: z.string().trim().min(5, 'Rejection reason must be at least 5 characters.').max(1000, 'Rejection reason must be at most 1000 characters.'),
}).strict();

const page = {
  page: z.coerce.number().int().min(1, 'Page must start from 1.').default(1),
  limit: z.coerce.number().int().min(1).max(100, 'Limit must be at most 100.').default(20),
};
const status = z.enum(['SUBMITTED', 'CONFIRMED', 'REJECTED']).optional();
export const technicianListQuerySchema = z.object({ status, ...page }).strict();
export const officeListQuerySchema = z.object({ status, technician_id: id.optional(), ...page }).strict();
