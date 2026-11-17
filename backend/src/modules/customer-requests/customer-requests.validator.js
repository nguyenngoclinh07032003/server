import { z } from 'zod';
import { historyFilterFields, checkDateRange } from '../../shared/utils/history-filter.js';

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
  z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.'),
]).transform((v) => String(v));

const serviceIdOrSlugSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String),
  z.string().trim().transform((v) => MOBILE_SERVICE_SLUG_MAP[v] || v)
    .refine((v) => /^[1-9]\d{0,18}$/.test(v), 'service_id must be a valid ID or a standard service code.'),
]);

const safeString = (max, label) =>
  z.string()
    .trim()
    .max(max, `${label} must be at most ${max} characters.`)
    .regex(/^[^<>]*$/, `${label} must not contain unsafe HTML characters.`);

const wardCodeSchema = z.number({ invalid_type_error: 'ward_code must be a number.' }).int().positive('ward_code must be a positive integer.');

export const requestIdParamSchema = z.object({
  id: positiveBigIntSchema,
});

// Tọa độ nhà khách do app gửi (ghim bản đồ / GPS máy), dùng kiểm tra bán kính check-in của thợ.
// Gửi đủ cả latitude và longitude hoặc không gửi; khi sửa, gửi null cả hai để xóa.
const locationFields = {
  latitude: z.number({ invalid_type_error: 'latitude must be a number.' }).min(-90, 'Invalid latitude.').max(90, 'Invalid latitude.').optional().nullable(),
  longitude: z.number({ invalid_type_error: 'longitude must be a number.' }).min(-180, 'Invalid longitude.').max(180, 'Invalid longitude.').optional().nullable(),
};
const sameKind = (v) => (v === undefined ? 'missing' : v === null ? 'null' : 'value');
const bothCoordinates = [
  (d) => sameKind(d.latitude) === sameKind(d.longitude),
  { message: 'Send latitude and longitude together.', path: ['longitude'] },
];

export const newAddressSchema = z.object({
  address_text: z.string().trim().min(5, 'Address must be at least 5 characters.').max(500, 'Address must be at most 500 characters.'),
  contact_name: safeString(200, 'Contact name').min(2, 'Contact name must be at least 2 characters.'),
  contact_phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Invalid contact phone number.'),
  is_default: z.boolean().optional().default(false),
  // Phường/xã Hà Nội sau sáp nhập (GET /locations/hanoi/wards). Khi có, address_text chỉ cần số nhà + đường.
  ward_code: wardCodeSchema.optional().nullable(),
  ...locationFields,
}).refine(...bothCoordinates);

// Số lượng tối đa của một dịch vụ trong đơn (khớp chk_request_service_qty trong DB).
export const MAX_SERVICE_QUANTITY = 20;

export const requestItemSchema = z.object({
  service_id: serviceIdOrSlugSchema,
  // App gửi { id, qty }; mặc định 1. Dòng trùng service_id được cộng dồn ở Service.
  quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1.').max(MAX_SERVICE_QUANTITY, `Quantity must be at most ${MAX_SERVICE_QUANTITY}.`).optional(),
  qty: z.coerce.number().int().min(1, 'Quantity must be at least 1.').max(MAX_SERVICE_QUANTITY, `Quantity must be at most ${MAX_SERVICE_QUANTITY}.`).optional(),
  notes: safeString(500, 'Service notes').optional().nullable(),
}).transform(({ qty, quantity, ...rest }) => ({ ...rest, quantity: quantity ?? qty ?? 1 }));

const isoDateTimeSchema = z.string().datetime({ offset: true }).or(z.string().datetime());

// Loại nhà / vị trí thi công (appmobile data.js SITE_CONDITIONS).
export const SITE_CONDITIONS = ['nha-pho', 'chung-cu', 'vi-tri-cao', 'van-phong'];
// Phương thức thanh toán (appmobile data.js PAYMENTS, khớp chk_payment_method).
export const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'CARD_ATM', 'VNPAY', 'CARD_INTERNATIONAL', 'GOOGLE_PAY', 'APPLE_PAY', 'PAYOS'];
// Khung giờ hẹn dài nhất (app dùng khung 2 tiếng).
export const MAX_SLOT_MS = 12 * 60 * 60 * 1000;

const bookingItemsSchema = z.array(requestItemSchema)
  .min(1, 'A request must include at least 1 service.').max(10, 'At most 10 services per request.');
// Mã voucher: mã trong ví của khách (vd. DIEM20K7QX2M9) hoặc mã công khai (vd. THO20).
const voucherCodeSchema = z.string().trim().min(3, 'Invalid voucher code.').max(50, 'Invalid voucher code.')
  .regex(/^[A-Za-z0-9]+$/, 'Voucher code may only contain letters and digits.').optional().nullable();

// Xem trước tiền trước khi đặt (cùng cách tính với POST /customer/requests, không lưu gì).
export const quotePreviewSchema = z.object({
  items: bookingItemsSchema,
  voucher_code: voucherCodeSchema,
}).strict();

// Trường đặt đơn dùng chung cho khách (app) và văn phòng đặt hộ (hotline).
const bookingFields = {
  service_address_id: positiveBigIntSchema.optional().nullable(),
  new_address: newAddressSchema.optional().nullable(),
  preferred_time: isoDateTimeSchema.optional().nullable(),
  // Cuối khung giờ hẹn (vd 08:00 -> 10:00).
  preferred_time_end: isoDateTimeSchema.optional().nullable(),
  problem_description: z.string().trim().max(1000, 'Problem description must be at most 1000 characters.').optional().nullable(),
  site_condition: z.enum(SITE_CONDITIONS, { message: 'Invalid house type.' }).optional().nullable(),
  preferred_payment_method: z.enum(PAYMENT_METHODS, { message: 'Invalid payment method.' }).optional().nullable(),
  // Mã thợ khách muốn chỉ định (app: workerCode), chỉ là mong muốn, Manager quyết định.
  preferred_technician_code: z.string().trim().max(50, 'Technician code must be at most 50 characters.')
    .regex(/^[A-Za-z0-9_-]*$/, 'Technician code may only contain letters, digits, "-" and "_".').optional().nullable(),
  items: bookingItemsSchema,
  voucher_code: voucherCodeSchema,
};
const withBookingRules = (schema) => schema.refine(
  (data) => Boolean(data.service_address_id || data.new_address),
  { message: 'Please select a saved address or enter a new address.', path: ['service_address_id'] }
).refine(
  (data) => {
    if (!data.preferred_time_end) return true;
    if (!data.preferred_time) return false;
    const span = new Date(data.preferred_time_end) - new Date(data.preferred_time);
    return span > 0 && span <= MAX_SLOT_MS;
  },
  { message: 'End time must be after start time (window of at most 12 hours) and preferred_time is required.', path: ['preferred_time_end'] }
);

export const createCustomerRequestSchema = withBookingRules(z.object(bookingFields));

// Văn phòng đặt hộ khách gọi hotline: khách có sẵn (customer_id) hoặc nhập tên + SĐT (tìm theo SĐT, chưa có thì tạo hồ sơ khách không tài khoản).
export const officeCreateRequestSchema = withBookingRules(z.object({
  ...bookingFields,
  customer_id: positiveBigIntSchema.optional(),
  customer: z.object({
    name: safeString(200, 'Customer name').min(2, 'Customer name must be at least 2 characters.'),
    phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Invalid customer phone number.'),
    email: z.string().trim().toLowerCase().email('Invalid email.').max(254).optional().nullable(),
  }).strict().optional(),
}).strict()).refine((d) => Boolean(d.customer_id || d.customer),
  { message: 'Select an existing customer or enter the customer name and phone.', path: ['customer'] });

export const cancelCustomerRequestSchema = z.object({
  reason: z.string().trim().min(3, 'Cancellation reason must be at least 3 characters.').max(500, 'Cancellation reason must be at most 500 characters.'),
});

export const quotationDecisionSchema = z.object({
  // REVISE = khách yêu cầu thợ báo giá lại (app: respondQuote 'revise').
  decision: z.enum(['APPROVED', 'REJECTED', 'REVISE'], {
    message: 'Quotation decision must be APPROVED, REJECTED or REVISE.',
  }),
  rejection_reason: z.string().trim().max(500, 'Rejection reason must be at most 500 characters.').optional().nullable(),
});

// Sửa địa chỉ: gửi trường nào sửa trường đó.
export const updateAddressSchema = z.object({
  ward_code: wardCodeSchema.optional().nullable(),
  address_text: z.string().trim().min(5, 'Address must be at least 5 characters.').max(500, 'Address must be at most 500 characters.').optional(),
  contact_name: safeString(200, 'Contact name').min(2, 'Contact name must be at least 2 characters.').optional(),
  contact_phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Invalid contact phone number.').optional(),
  is_default: z.boolean().optional(),
  ...locationFields,
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'No information to update.' })
  .refine(...bothCoordinates)
  // Đổi phường/xã thì gửi kèm số nhà + đường để ghép lại địa chỉ đầy đủ.
  .refine((d) => d.ward_code === undefined || d.address_text !== undefined,
    { message: 'Send address_text together with ward_code.', path: ['address_text'] });

export const addressIdParamSchema = z.object({ id: positiveBigIntSchema });

// Sửa đơn khi còn chờ tiếp nhận (app: updatePendingRequest).
export const updatePendingRequestSchema = z.object({
  preferred_time: isoDateTimeSchema.optional(),
  preferred_time_end: isoDateTimeSchema.optional().nullable(),
  problem_description: z.string().trim().max(1000, 'Problem description must be at most 1000 characters.').optional().nullable(),
  site_condition: z.enum(SITE_CONDITIONS, { message: 'Invalid house type.' }).optional().nullable(),
  preferred_payment_method: z.enum(PAYMENT_METHODS, { message: 'Invalid payment method.' }).optional().nullable(),
  preferred_technician_code: z.string().trim().max(50).regex(/^[A-Za-z0-9_-]*$/, 'Technician code may only contain letters, digits, "-" and "_".').optional().nullable(),
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'No information to update.' });

// Khách yêu cầu bảo hành cho đơn đã hoàn thành (app: requestWarranty).
// Hỗ trợ cả payload cũ ({ note }) lẫn payload đặt lịch đầy đủ (scheduled_date, time_slot, issue_description...).
export const warrantyRequestSchema = z.object({
  note: z.string().trim().max(1000, 'Problem description must be at most 1000 characters.').optional().nullable(),
  issue_description: z.string().trim().max(1000, 'Issue description must be at most 1000 characters.').optional().nullable(),
  scheduled_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'scheduled_date must use YYYY-MM-DD format.').optional().nullable(),
  time_slot: z.string().trim().max(30).optional().nullable(),
  contact_phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Invalid contact phone number.').optional().nullable(),
  contact_address: z.string().trim().min(5, 'Contact address must be at least 5 characters.').max(500).optional().nullable(),
  attachment_urls: z.array(z.string().trim().url().max(1000)).max(10).optional().nullable(),
}).strict();

export const customerReviewSchema = z.object({
  rating: z.coerce.number().int().min(1, 'Rating must be between 1 and 5 stars.').max(5, 'Rating must be at most 5 stars.'),
  review_text: z.string().trim().max(1000, 'Review text must be at most 1000 characters.').optional().nullable(),
  punctuality_rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
  attitude_rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
  expertise_rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
});

// Lịch sử đơn của khách: lọc nhóm / trạng thái, tìm theo mã đơn, khoảng ngày tạo đơn (giờ VN).
export const customerRequestListQuerySchema = z.object({
  status: z.enum([
    'ALL', 'ACTIVE', 'COMPLETED', 'CANCELLED',
    'RECEIVED', 'ASSIGNED', 'IN_PROGRESS',
    'DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR', 'OUT_OF_WARRANTY', 'WARRANTY_PENDING',
    'PENDING_REVIEW', 'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'READY_FOR_ACCEPTANCE',
    'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF',
  ]).default('ALL'),
  ...historyFilterFields,
  page: z.coerce.number().int().min(1, 'Page must start from 1.').default(1),
  limit: z.coerce.number().int().min(1).max(50, 'Limit must be at most 50 records per page.').default(10),
}).superRefine(checkDateRange);
