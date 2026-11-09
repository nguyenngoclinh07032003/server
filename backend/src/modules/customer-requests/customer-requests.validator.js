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

// Số lượng tối đa của một dịch vụ trong đơn (khớp chk_request_service_qty trong DB).
export const MAX_SERVICE_QUANTITY = 20;

export const requestItemSchema = z.object({
  service_id: serviceIdOrSlugSchema,
  // App gửi { id, qty }; mặc định 1. Dòng trùng service_id được cộng dồn ở Service.
  quantity: z.coerce.number().int().min(1, 'Số lượng tối thiểu 1.').max(MAX_SERVICE_QUANTITY, `Số lượng tối đa ${MAX_SERVICE_QUANTITY}.`).optional(),
  qty: z.coerce.number().int().min(1, 'Số lượng tối thiểu 1.').max(MAX_SERVICE_QUANTITY, `Số lượng tối đa ${MAX_SERVICE_QUANTITY}.`).optional(),
  notes: safeString(500, 'Ghi chú dịch vụ').optional().nullable(),
}).transform(({ qty, quantity, ...rest }) => ({ ...rest, quantity: quantity ?? qty ?? 1 }));

const isoDateTimeSchema = z.string().datetime({ offset: true }).or(z.string().datetime());

// Loại nhà / vị trí thi công (appmobile data.js SITE_CONDITIONS).
export const SITE_CONDITIONS = ['nha-pho', 'chung-cu', 'vi-tri-cao', 'van-phong'];
// Phương thức thanh toán (appmobile data.js PAYMENTS, khớp chk_payment_method).
export const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'CARD_ATM', 'VNPAY', 'CARD_INTERNATIONAL', 'GOOGLE_PAY', 'APPLE_PAY', 'PAYOS'];
// Khung giờ hẹn dài nhất (app dùng khung 2 tiếng).
const MAX_SLOT_MS = 12 * 60 * 60 * 1000;

export const createCustomerRequestSchema = z.object({
  service_address_id: positiveBigIntSchema.optional().nullable(),
  new_address: newAddressSchema.optional().nullable(),
  preferred_time: isoDateTimeSchema.optional().nullable(),
  // Cuối khung giờ hẹn (vd 08:00 -> 10:00).
  preferred_time_end: isoDateTimeSchema.optional().nullable(),
  problem_description: z.string().trim().max(1000, 'Mô tả vấn đề tối đa 1000 ký tự.').optional().nullable(),
  site_condition: z.enum(SITE_CONDITIONS, { message: 'Loại nhà không hợp lệ.' }).optional().nullable(),
  preferred_payment_method: z.enum(PAYMENT_METHODS, { message: 'Phương thức thanh toán không hợp lệ.' }).optional().nullable(),
  // Mã thợ khách muốn chỉ định (app: workerCode), chỉ là mong muốn, Manager quyết định.
  preferred_technician_code: z.string().trim().max(50, 'Mã thợ tối đa 50 ký tự.')
    .regex(/^[A-Za-z0-9_-]*$/, 'Mã thợ chỉ gồm chữ, số, "-" và "_".').optional().nullable(),
  items: z.array(requestItemSchema).min(1, 'Đơn hàng phải chọn ít nhất 1 dịch vụ.').max(10, 'Tối đa 10 dịch vụ mỗi đơn.'),
  // Mã voucher: mã trong ví của khách (vd. DIEM20K7QX2M9) hoặc mã công khai (vd. THO20).
  voucher_code: z.string().trim().min(3, 'Mã voucher không hợp lệ.').max(50, 'Mã voucher không hợp lệ.')
    .regex(/^[A-Za-z0-9]+$/, 'Mã voucher chỉ gồm chữ và số.').optional().nullable(),
}).refine(
  (data) => Boolean(data.service_address_id || data.new_address),
  { message: 'Vui lòng chọn địa chỉ có sẵn hoặc nhập địa chỉ mới.', path: ['service_address_id'] }
).refine(
  (data) => {
    if (!data.preferred_time_end) return true;
    if (!data.preferred_time) return false;
    const span = new Date(data.preferred_time_end) - new Date(data.preferred_time);
    return span > 0 && span <= MAX_SLOT_MS;
  },
  { message: 'Giờ kết thúc phải sau giờ bắt đầu (khung tối đa 12 giờ) và cần có preferred_time.', path: ['preferred_time_end'] }
);

export const cancelCustomerRequestSchema = z.object({
  reason: z.string().trim().min(3, 'Lý do hủy tối thiểu 3 ký tự.').max(500, 'Lý do hủy tối đa 500 ký tự.'),
});

export const quotationDecisionSchema = z.object({
  // REVISE = khách yêu cầu thợ báo giá lại (app: respondQuote 'revise').
  decision: z.enum(['APPROVED', 'REJECTED', 'REVISE'], {
    message: 'Quyết định báo giá phải là APPROVED, REJECTED hoặc REVISE.',
  }),
  rejection_reason: z.string().trim().max(500, 'Lý do từ chối tối đa 500 ký tự.').optional().nullable(),
});

// Sửa địa chỉ: gửi trường nào sửa trường đó.
export const updateAddressSchema = z.object({
  address_text: z.string().trim().min(5, 'Địa chỉ tối thiểu 5 ký tự.').max(500, 'Địa chỉ tối đa 500 ký tự.').optional(),
  contact_name: safeString(200, 'Tên liên hệ').min(2, 'Tên liên hệ tối thiểu 2 ký tự.').optional(),
  contact_phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Số điện thoại liên hệ không hợp lệ.').optional(),
  is_default: z.boolean().optional(),
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'Không có thông tin nào để cập nhật.' });

export const addressIdParamSchema = z.object({ id: positiveBigIntSchema });

// Sửa đơn khi còn chờ tiếp nhận (app: updatePendingRequest).
export const updatePendingRequestSchema = z.object({
  preferred_time: isoDateTimeSchema.optional(),
  preferred_time_end: isoDateTimeSchema.optional().nullable(),
  problem_description: z.string().trim().max(1000, 'Mô tả vấn đề tối đa 1000 ký tự.').optional().nullable(),
  site_condition: z.enum(SITE_CONDITIONS, { message: 'Loại nhà không hợp lệ.' }).optional().nullable(),
  preferred_payment_method: z.enum(PAYMENT_METHODS, { message: 'Phương thức thanh toán không hợp lệ.' }).optional().nullable(),
  preferred_technician_code: z.string().trim().max(50).regex(/^[A-Za-z0-9_-]*$/, 'Mã thợ chỉ gồm chữ, số, "-" và "_".').optional().nullable(),
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'Không có thông tin nào để cập nhật.' });

// Khách yêu cầu bảo hành cho đơn đã hoàn thành (app: requestWarranty).
export const warrantyRequestSchema = z.object({
  note: z.string().trim().max(1000, 'Mô tả lỗi tối đa 1000 ký tự.').optional().nullable(),
}).strict();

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
