import { z } from 'zod';
import { bodyId, idParam } from '../../shared/utils/validation.js';

// id: chuỗi số nguyên dương cho URL params; bodyId (dùng chung): id trong JSON chuẩn hóa sang chuỗi; note: ghi chú <= 1000 ký tự.
const id = idParam;
const note = z.string().trim().max(1000, 'Ghi chú tối đa 1000 ký tự.');

// Thợ nộp tiền mặt đã thu: chọn các khoản (payment_id) trong danh sách "chưa bàn giao" (1..100 khoản, không trùng lặp).
export const submitHandoverSchema = z.object({
  payment_ids: z.array(bodyId, { required_error: 'Vui lòng chọn khoản thanh toán.' })
    .min(1, 'Chọn ít nhất một khoản thanh toán.').max(100, 'Mỗi phiếu bàn giao tối đa 100 khoản thanh toán.')
    .refine((ids) => new Set(ids).size === ids.length, 'Danh sách khoản thanh toán không được trùng lặp.'),
  notes: note.optional().nullable(),
}).strict();

// confirmHandoverSchema: ghi chú tùy chọn khi văn phòng xác nhận nhận đủ tiền; rejectHandoverSchema: bắt buộc lý do >= 5 ký tự khi từ chối.
export const confirmHandoverSchema = z.object({ note: note.optional().nullable() }).strict();
export const rejectHandoverSchema = z.object({
  reason: z.string().trim().min(5, 'Lý do từ chối phải có ít nhất 5 ký tự.').max(1000, 'Lý do từ chối tối đa 1000 ký tự.'),
}).strict();

// Bộ lọc phân trang và trạng thái dùng chung cho danh sách đợt bàn giao của thợ và văn phòng.
const page = {
  page: z.coerce.number().int().min(1, 'Số trang phải bắt đầu từ 1.').default(1),
  limit: z.coerce.number().int().min(1).max(100, 'Số bản ghi mỗi trang tối đa 100.').default(20),
};
const status = z.enum(['SUBMITTED', 'CONFIRMED', 'REJECTED']).optional();
export const technicianListQuerySchema = z.object({ status, ...page }).strict();
export const officeListQuerySchema = z.object({ status, technician_id: id.optional(), ...page }).strict();
