import { z } from 'zod';

const reason = z.string().trim().min(5, 'Lý do phải có ít nhất 5 ký tự.').max(500, 'Lý do tối đa 500 ký tự.');
const code = (label) => z.string().trim().min(1).max(100, `${label} tối đa 100 ký tự.`);

// Đổi linh kiện mới trong thời hạn bảo hành: lý do bắt buộc; số serial / mã bảo hành hãng của linh kiện mới (nếu có).
export const replaceSchema = z.object({
  reason,
  serial_number: code('Số serial').nullable().optional(),
  external_warranty_code: code('Mã bảo hành hãng').nullable().optional(),
}).strict();

// Hủy bảo hành linh kiện (nhập sai, khách tự thay linh kiện khác...): lý do bắt buộc.
export const voidSchema = z.object({ reason }).strict();

// Văn phòng nhập bảo hành linh kiện MUA NGOÀI sau khi thợ gắn ảnh hóa đơn (27/11/2026): số ngày bắt buộc;
// số serial / mã bảo hành hãng nếu có (không gửi = giữ nguyên, gửi null = xóa).
export const setWarrantySchema = z.object({
  warranty_days: z.coerce.number().int('Số ngày bảo hành phải là số nguyên.')
    .min(1, 'Số ngày bảo hành phải từ 1 đến 3650.').max(3650, 'Số ngày bảo hành phải từ 1 đến 3650.'),
  serial_number: code('Số serial').nullable().optional(),
  external_warranty_code: code('Mã bảo hành hãng').nullable().optional(),
}).strict();
