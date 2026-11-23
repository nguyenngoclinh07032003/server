import { z } from 'zod';

// Id trên URL: chuỗi số nguyên dương (BIGINT).
const id = z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.');
export const requestParamsSchema = z.object({ id });
export const acceptanceParamsSchema = z.object({ id, recordId: id });
export const invoiceParamsSchema = z.object({ id, invoiceId: id });

const notes = z.string().trim().max(1000, 'Notes must be at most 1000 characters.');
const isoDateTime = z.string().datetime({ offset: true }).or(z.string().datetime());
// Ngày YYYY-MM-DD có thật (không nhận 2026-02-30).
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format.')
  .refine((v) => new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, 'Date is not valid.');
// Số tiền nhập tay từ chứng từ: không âm, tối đa 13 chữ số phần nguyên, 2 chữ số thập phân (DECIMAL(15,2)).
const amount = z.union([z.number(), z.string()]).transform(String)
  .pipe(z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'Invoice amount must be a non-negative number with at most 2 decimals.'));
// PATCH phải gửi ít nhất một trường.
const notEmpty = (d) => Object.keys(d).length > 0;

// Biên bản nghiệm thu (acceptance_record): kết quả + cách khách xác nhận (ký trên app, OTP, giấy).
const acceptanceFields = {
  acceptance_outcome: z.enum(['PASSED', 'FAILED']),
  customer_confirmation_method: z.enum(['APP_SIGNATURE', 'OTP', 'PAPER']),
  acceptance_date: isoDateTime.refine((v) => new Date(v).getTime() <= Date.now() + 5 * 60 * 1000,
    'Acceptance date cannot be in the future.'),
  notes: notes.nullable(),
};
export const createAcceptanceSchema = z.object({
  ...acceptanceFields,
  acceptance_date: acceptanceFields.acceptance_date.optional(),
  notes: acceptanceFields.notes.optional(),
}).strict();
export const updateAcceptanceSchema = z.object(acceptanceFields).partial().strict()
  .refine(notEmpty, { message: 'Provide at least one field to update.', path: ['acceptance_outcome'] });

// Hóa đơn chứng từ (invoice_record): số hóa đơn, ngày xuất, số tiền ghi trên hóa đơn, trạng thái.
const invoiceFields = {
  invoice_reference: z.string().trim().min(1, 'Invoice reference is required.').max(100, 'Invoice reference must be at most 100 characters.'),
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
  .refine(notEmpty, { message: 'Provide at least one field to update.', path: ['invoice_status'] });
