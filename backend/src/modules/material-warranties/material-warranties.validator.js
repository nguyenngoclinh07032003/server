import { z } from 'zod';

const reason = z.string().trim().min(5, 'Reason must be at least 5 characters.').max(500, 'Reason must be at most 500 characters.');
const code = (label) => z.string().trim().min(1).max(100, `${label} must be at most 100 characters.`);

// Đổi linh kiện mới trong thời hạn bảo hành: lý do bắt buộc; số serial / mã bảo hành hãng của linh kiện mới (nếu có).
export const replaceSchema = z.object({
  reason,
  serial_number: code('Serial number').nullable().optional(),
  external_warranty_code: code('External warranty code').nullable().optional(),
}).strict();

// Hủy bảo hành linh kiện (nhập sai, khách tự thay linh kiện khác...): lý do bắt buộc.
export const voidSchema = z.object({ reason }).strict();

// Văn phòng nhập bảo hành linh kiện MUA NGOÀI sau khi thợ gắn ảnh hóa đơn (27/11/2026): số ngày bắt buộc;
// số serial / mã bảo hành hãng nếu có (không gửi = giữ nguyên, gửi null = xóa).
export const setWarrantySchema = z.object({
  warranty_days: z.coerce.number().int('Warranty days must be a whole number.')
    .min(1, 'Warranty days must be between 1 and 3650.').max(3650, 'Warranty days must be between 1 and 3650.'),
  serial_number: code('Serial number').nullable().optional(),
  external_warranty_code: code('External warranty code').nullable().optional(),
}).strict();
