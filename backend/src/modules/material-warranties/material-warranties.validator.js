import { z } from 'zod';

// Id trên URL: chuỗi số nguyên dương (BIGINT).
const id = z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.');
export const warrantyParamsSchema = z.object({ id, warrantyId: id });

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
