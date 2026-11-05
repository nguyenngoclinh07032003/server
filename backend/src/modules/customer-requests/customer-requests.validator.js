import { z } from 'zod';

const positiveBigIntSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  z.string().regex(/^[1-9]\d{0,18}$/, 'ID phải là số nguyên dương hợp lệ.'),
]).transform((v) => String(v));

const safeString = (max, label) =>
  z.string()
    .trim()
    .max(max, `${label} tối đa ${max} ký tự.`)
    .regex(/^[^<>]*$/, `${label} không được chứa ký tự HTML nguy hiểm.`);

export const requestIdParamSchema = z.object({
  id: positiveBigIntSchema,
});

export const newAddressSchema = z.object({
  address_text: z.string().trim().min(5, 'Địa chỉ tối thiểu 5 ký tự.').max(500, 'Địa chỉ tối đa 500 ký tự.'),
  contact_name: safeString(200, 'Tên liên hệ').min(2, 'Tên liên hệ tối thiểu 2 ký tự.'),
  contact_phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Số điện thoại liên hệ không hợp lệ.'),
});

export const requestItemSchema = z.object({
  service_id: positiveBigIntSchema,
  notes: safeString(500, 'Ghi chú dịch vụ').optional().nullable(),
});

export const createCustomerRequestSchema = z.object({
  service_address_id: positiveBigIntSchema.optional().nullable(),
  new_address: newAddressSchema.optional().nullable(),
  preferred_time: z.string().datetime({ offset: true }).optional().nullable()
    .or(z.string().datetime().optional().nullable()),
  problem_description: z.string().trim().max(1000, 'Mô tả vấn đề tối đa 1000 ký tự.').optional().nullable(),
  items: z.array(requestItemSchema).min(1, 'Đơn hàng phải chọn ít nhất 1 dịch vụ.').max(10, 'Tối đa 10 dịch vụ mỗi đơn.'),
}).refine(
  (data) => Boolean(data.service_address_id || data.new_address),
  { message: 'Vui lòng chọn địa chỉ có sẵn hoặc nhập địa chỉ mới.', path: ['service_address_id'] }
);

export const cancelCustomerRequestSchema = z.object({
  reason: z.string().trim().min(3, 'Lý do hủy tối thiểu 3 ký tự.').max(500, 'Lý do hủy tối đa 500 ký tự.'),
});

export const customerRequestListQuerySchema = z.object({
  status: z.enum([
    'ALL', 'ACTIVE', 'COMPLETED', 'CANCELLED',
    'RECEIVED', 'ASSIGNED', 'IN_PROGRESS',
    'DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR',
  ]).default('ALL'),
  page: z.coerce.number().int().min(1, 'Số trang bắt đầu từ 1.').default(1),
  limit: z.coerce.number().int().min(1).max(50, 'Giới hạn tối đa 50 bản ghi mỗi trang.').default(10),
});
