// z (Zod): kiểm tra hợp lệ params, body và query cho luồng bàn giao tiền mặt thợ -> văn phòng.
import { z } from 'zod';

// id: chuỗi số nguyên dương cho URL params; bodyId: nhận số hoặc chuỗi trong JSON rồi chuẩn hóa sang chuỗi; note: ghi chú <= 1000 ký tự.
const id = z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.');
const bodyId = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,18}$/)])
  .transform(String);
const note = z.string().trim().max(1000, 'Note must be at most 1000 characters.');

// handoverParamsSchema: kiểm tra :id đợt bàn giao trên URL.
export const handoverParamsSchema = z.object({ id });

// Thợ nộp tiền mặt đã thu: chọn các khoản (payment_id) trong danh sách "chưa bàn giao" (1..100 khoản, không trùng lặp).
export const submitHandoverSchema = z.object({
  payment_ids: z.array(bodyId, { required_error: 'payment_ids is required.' })
    .min(1, 'Select at least one payment.').max(100, 'At most 100 payments per handover.')
    .refine((ids) => new Set(ids).size === ids.length, 'payment_ids must not contain duplicates.'),
  notes: note.optional().nullable(),
}).strict();

// confirmHandoverSchema: ghi chú tùy chọn khi văn phòng xác nhận nhận đủ tiền; rejectHandoverSchema: bắt buộc lý do >= 5 ký tự khi từ chối.
export const confirmHandoverSchema = z.object({ note: note.optional().nullable() }).strict();
export const rejectHandoverSchema = z.object({
  reason: z.string().trim().min(5, 'Rejection reason must be at least 5 characters.').max(1000, 'Rejection reason must be at most 1000 characters.'),
}).strict();

// Bộ lọc phân trang và trạng thái dùng chung cho danh sách đợt bàn giao của thợ và văn phòng.
const page = {
  page: z.coerce.number().int().min(1, 'Page must start from 1.').default(1),
  limit: z.coerce.number().int().min(1).max(100, 'Limit must be at most 100.').default(20),
};
const status = z.enum(['SUBMITTED', 'CONFIRMED', 'REJECTED']).optional();
export const technicianListQuerySchema = z.object({ status, ...page }).strict();
export const officeListQuerySchema = z.object({ status, technician_id: id.optional(), ...page }).strict();
