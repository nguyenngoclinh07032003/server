import { z } from 'zod';

// Ánh xạ 1-1 mã slug dịch vụ trên App Mobile sang service_id chuẩn trong bảng hrmss.service (1..28)
export const MOBILE_SERVICE_SLUG_MAP = {
  'vs-ml-1': '1',
  'vs-ml-am-tran': '2',
  'gas-410-1hp': '3',
  'vs-ml-tu-dung': '4',
  'gas-410-2hp': '5',
  'gas-r22-1hp': '6',
  'vs-ml-chuyen-sau': '7',
  'gas-r22-2hp': '8',
  'vs-mg-tren': '9',
  'vs-mg-truoc': '10',
  'vs-mg-quan-ao': '11',
  'vs-tl-300': '12',
  'vs-tl-side': '13',
  'vs-tl-tren300': '14',
  'vs-bnn': '15',
  'vs-nlmt-300': '16',
  'vs-nlmt-tren300': '17',
  'vs-bon-2500': '18',
  'vs-bon-duoi': '19',
  'vs-hut-mui': '20',
  'vs-quat-dh': '21',
  'vs-quat-dung': '22',
  'vs-loc-kk': '23',
  'sc-ml': '24',
  'sc-mg': '25',
  'sc-tl': '26',
  'td-ml': '27',
  'td-mg': '28',
};

const positiveBigIntSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  z.string().regex(/^[1-9]\d{0,18}$/, 'ID phải là số nguyên dương hợp lệ.'),
]).transform((v) => String(v));

const serviceIdOrSlugSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String),
  z.string().trim().transform((v) => MOBILE_SERVICE_SLUG_MAP[v] || v)
    .refine((v) => /^[1-9]\d{0,18}$/.test(v), 'service_id phải là ID hợp lệ hoặc mã dịch vụ chuẩn.'),
]);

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
  is_default: z.boolean().optional().default(false),
});

export const requestItemSchema = z.object({
  service_id: serviceIdOrSlugSchema,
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

export const quotationDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED'], {
    message: 'Quyết định báo giá phải là APPROVED hoặc REJECTED.',
  }),
  rejection_reason: z.string().trim().max(500, 'Lý do từ chối tối đa 500 ký tự.').optional().nullable(),
});

export const customerReviewSchema = z.object({
  rating: z.coerce.number().int().min(1, 'Điểm đánh giá từ 1 đến 5 sao.').max(5, 'Điểm đánh giá tối đa 5 sao.'),
  review_text: z.string().trim().max(1000, 'Nhận xét tối đa 1000 ký tự.').optional().nullable(),
  punctuality_rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
  attitude_rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
  expertise_rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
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
