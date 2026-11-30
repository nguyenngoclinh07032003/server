import { z } from 'zod';
import { isoDateTime } from '../../shared/utils/validation.js';

const notes = z.string().trim().max(1000, 'Ghi chú tối đa 1000 ký tự.');
// Ngày YYYY-MM-DD có thật (không nhận 2026-02-30).
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải theo định dạng YYYY-MM-DD.')
  .refine((v) => new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, 'Ngày không hợp lệ.');
// Số tiền nhập tay từ chứng từ: không âm, tối đa 13 chữ số phần nguyên, 2 chữ số thập phân (DECIMAL(15,2)).
const amount = z.union([z.number(), z.string()]).transform(String)
  .pipe(z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'Số tiền hóa đơn phải là số không âm, tối đa 2 chữ số thập phân.'));
// PATCH phải gửi ít nhất một trường.
const notEmpty = (d) => Object.keys(d).length > 0;

// Biên bản nghiệm thu (acceptance_record): kết quả + cách khách xác nhận (ký trên app, OTP, giấy).
const acceptanceFields = {
  acceptance_outcome: z.enum(['PASSED', 'FAILED']),
  customer_confirmation_method: z.enum(['APP_SIGNATURE', 'OTP', 'PAPER']),
  acceptance_date: isoDateTime.refine((v) => new Date(v).getTime() <= Date.now() + 5 * 60 * 1000,
    'Ngày nghiệm thu không được ở tương lai.'),
  notes: notes.nullable(),
};
export const createAcceptanceSchema = z.object({
  ...acceptanceFields,
  acceptance_date: acceptanceFields.acceptance_date.optional(),
  notes: acceptanceFields.notes.optional(),
}).strict();
export const updateAcceptanceSchema = z.object(acceptanceFields).partial().strict()
  .refine(notEmpty, { message: 'Vui lòng nhập ít nhất một trường cần cập nhật.', path: ['acceptance_outcome'] });

// Hóa đơn chứng từ (invoice_record): số hóa đơn, ngày xuất, số tiền ghi trên hóa đơn, trạng thái.
const invoiceFields = {
  invoice_reference: z.string().trim().min(1, 'Vui lòng nhập số hóa đơn.').max(100, 'Số hóa đơn tối đa 100 ký tự.'),
  invoice_amount: amount,
  issued_date: day,
  notes: notes.nullable(),
};
export const createInvoiceSchema = z.object({
  ...invoiceFields,
  issued_date: invoiceFields.issued_date.optional(),
  notes: invoiceFields.notes.optional(),
}).strict();
export const updateInvoiceSchema = z.object({ ...invoiceFields, invoice_status: z.enum(['ISSUED', 'PAID', 'CANCELLED']) })
  .partial().strict()
  .refine(notEmpty, { message: 'Vui lòng nhập ít nhất một trường cần cập nhật.', path: ['invoice_status'] });
