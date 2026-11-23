// Thư viện Zod: khai báo "khuôn" dữ liệu hợp lệ; app gửi sai khuôn thì service báo lỗi 400 VALIDATION_ERROR.
import { z } from 'zod';
// Bộ lọc lịch sử dùng chung (search = tìm mã đơn, from/to = khoảng ngày) + hàm kiểm tra from không được sau to.
import { historyFilterFields, checkDateRange } from '../../shared/utils/history-filter.js';

// Ánh xạ 1-1 mã slug dịch vụ trên App Mobile sang service_id chuẩn trong bảng hrmss.service (1..28)
// Mục đích: app cũ gửi mã chữ (slug) thay vì số id; server tự đổi sang id để tra bảng dịch vụ.
export const MOBILE_SERVICE_SLUG_MAP = {
  // vs-ml-*: các gói vệ sinh máy lạnh (thường, âm trần...).
  'vs-ml-1': '1',
  'vs-ml-am-tran': '2',
  // gas-*: sạc gas máy lạnh theo loại gas (R410A / R22) và công suất (1HP / 2HP); xen kẽ vài mã vệ sinh máy lạnh khác.
  'gas-410-1hp': '3',
  'vs-ml-tu-dung': '4',
  'gas-410-2hp': '5',
  'gas-r22-1hp': '6',
  'vs-ml-chuyen-sau': '7',
  'gas-r22-2hp': '8',
  // vs-mg-*: các gói vệ sinh máy giặt (cửa trên, cửa trước...).
  'vs-mg-tren': '9',
  'vs-mg-truoc': '10',
  'vs-mg-quan-ao': '11',
  // vs-tl-*: vệ sinh tủ lạnh theo dung tích / kiểu tủ.
  'vs-tl-300': '12',
  'vs-tl-side': '13',
  'vs-tl-tren300': '14',
  // vs-bnn, vs-nlmt-*, vs-bon-*: vệ sinh bình nước nóng / bồn nước.
  'vs-bnn': '15',
  'vs-nlmt-300': '16',
  'vs-nlmt-tren300': '17',
  'vs-bon-2500': '18',
  'vs-bon-duoi': '19',
  // Vệ sinh máy hút mùi, quạt điều hòa, quạt đứng, máy lọc không khí.
  'vs-hut-mui': '20',
  'vs-quat-dh': '21',
  'vs-quat-dung': '22',
  'vs-loc-kk': '23',
  // sc-*: sửa chữa máy lạnh / máy giặt / tủ lạnh.
  'sc-ml': '24',
  'sc-mg': '25',
  'sc-tl': '26',
  // td-ml, td-mg: hai mã dịch vụ khác của máy lạnh / máy giặt trên app.
  'td-ml': '27',
  'td-mg': '28',
};

// Khuôn cho mọi mã số (id) từ app: nhận số nguyên dương hoặc chuỗi chỉ gồm chữ số (tối đa 19 số, vừa BIGINT).
// transform: đổi về chuỗi để id lớn không bị JavaScript làm tròn sai.
const positiveBigIntSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.'),
]).transform((v) => String(v));

// Khuôn cho service_id trong đơn: app có thể gửi id số, id dạng chuỗi hoặc mã slug (vd. 'sc-ml').
// Slug được đổi sang id qua MOBILE_SERVICE_SLUG_MAP; sau khi đổi vẫn phải là số nguyên dương, sai thì báo lỗi.
const serviceIdOrSlugSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String),
  z.string().trim().transform((v) => MOBILE_SERVICE_SLUG_MAP[v] || v)
    .refine((v) => /^[1-9]\d{0,18}$/.test(v), 'service_id must be a valid ID or a standard service code.'),
]);

// Hàm tạo khuôn chuỗi "an toàn": bỏ khoảng trắng 2 đầu, giới hạn độ dài max,
// và cấm ký tự < > để chặn chèn mã HTML/script (chống XSS). label = tên trường hiện trong câu báo lỗi.
const safeString = (max, label) =>
  z.string()
    .trim()
    .max(max, `${label} must be at most ${max} characters.`)
    .regex(/^[^<>]*$/, `${label} must not contain unsafe HTML characters.`);

// Mã phường/xã: phải là số nguyên dương (danh sách lấy từ GET /locations/hanoi/wards).
const wardCodeSchema = z.number({ invalid_type_error: 'ward_code must be a number.' }).int().positive('ward_code must be a positive integer.');

// Khuôn cho tham số :id trên URL của đơn (vd. /customer/requests/123) — chặn id rác trước khi xuống DB.
export const requestIdParamSchema = z.object({
  // id: số nguyên dương, sau khi kiểm tra được đổi thành chuỗi.
  id: positiveBigIntSchema,
});

// Tọa độ nhà khách do app gửi (ghim bản đồ / GPS máy), dùng kiểm tra bán kính check-in của thợ.
// Gửi đủ cả latitude và longitude hoặc không gửi; khi sửa, gửi null cả hai để xóa.
const locationFields = {
  // latitude = vĩ độ, phải trong khoảng -90..90; được bỏ trống hoặc null.
  latitude: z.number({ invalid_type_error: 'latitude must be a number.' }).min(-90, 'Invalid latitude.').max(90, 'Invalid latitude.').optional().nullable(),
  // longitude = kinh độ, phải trong khoảng -180..180; được bỏ trống hoặc null.
  longitude: z.number({ invalid_type_error: 'longitude must be a number.' }).min(-180, 'Invalid longitude.').max(180, 'Invalid longitude.').optional().nullable(),
};
// Phân loại một giá trị: 'missing' (không gửi), 'null' (gửi null để xóa) hoặc 'value' (có số).
const sameKind = (v) => (v === undefined ? 'missing' : v === null ? 'null' : 'value');
// Luật kiểm tra "vĩ độ và kinh độ phải cùng loại" (cùng gửi, cùng null hoặc cùng không gửi); dùng trong .refine.
const bothCoordinates = [
  // Hàm kiểm tra: đúng khi latitude và longitude cùng loại.
  (d) => sameKind(d.latitude) === sameKind(d.longitude),
  // Câu báo lỗi khi sai, gắn vào trường longitude để app hiện đúng chỗ.
  { message: 'Send latitude and longitude together.', path: ['longitude'] },
];

// Khuôn cho địa chỉ mới (thêm vào sổ địa chỉ hoặc nhập địa chỉ mới lúc đặt đơn).
export const newAddressSchema = z.object({
  // address_text: địa chỉ chữ, dài 5..500 ký tự.
  address_text: z.string().trim().min(5, 'Address must be at least 5 characters.').max(500, 'Address must be at most 500 characters.'),
  // contact_name: tên người liên hệ tại nhà, 2..200 ký tự, không có ký tự HTML.
  contact_name: safeString(200, 'Contact name').min(2, 'Contact name must be at least 2 characters.'),
  // contact_phone: số điện thoại di động Việt Nam (bắt đầu 0 hoặc +84, đủ 10 số).
  contact_phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Invalid contact phone number.'),
  // is_default: có đặt làm địa chỉ mặc định không; không gửi thì coi là false.
  is_default: z.boolean().optional().default(false),
  // Phường/xã Hà Nội sau sáp nhập (GET /locations/hanoi/wards). Khi có, address_text chỉ cần số nhà + đường.
  ward_code: wardCodeSchema.optional().nullable(),
  // Gắn thêm 2 trường tọa độ latitude/longitude (khai báo ở trên).
  ...locationFields,
// .refine: thêm luật vĩ độ và kinh độ phải gửi cùng nhau.
}).refine(...bothCoordinates);

// Số lượng tối đa của một dịch vụ trong đơn (khớp chk_request_service_qty trong DB).
export const MAX_SERVICE_QUANTITY = 20;

// Khuôn cho 1 dòng dịch vụ trong đơn (mỗi phần tử của mảng items).
export const requestItemSchema = z.object({
  // service_id: id dịch vụ hoặc mã slug của app.
  service_id: serviceIdOrSlugSchema,
  // App gửi { id, qty }; mặc định 1. Dòng trùng service_id được cộng dồn ở Service.
  quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1.').max(MAX_SERVICE_QUANTITY, `Quantity must be at most ${MAX_SERVICE_QUANTITY}.`).optional(),
  // qty: tên khác của số lượng mà app gửi; cùng giới hạn 1..20 như quantity.
  qty: z.coerce.number().int().min(1, 'Quantity must be at least 1.').max(MAX_SERVICE_QUANTITY, `Quantity must be at most ${MAX_SERVICE_QUANTITY}.`).optional(),
  // notes: ghi chú riêng cho dịch vụ này, tối đa 500 ký tự, không có ký tự HTML.
  notes: safeString(500, 'Service notes').optional().nullable(),
// transform: gộp qty và quantity thành một trường quantity (ưu tiên quantity, rồi qty, không có thì 1).
}).transform(({ qty, quantity, ...rest }) => ({ ...rest, quantity: quantity ?? qty ?? 1 }));

// Khuôn ngày giờ dạng ISO (vd. 2026-11-23T08:00:00+07:00); chấp nhận có hoặc không có múi giờ.
const isoDateTimeSchema = z.string().datetime({ offset: true }).or(z.string().datetime());

// Loại nhà / vị trí thi công (appmobile data.js SITE_CONDITIONS).
export const SITE_CONDITIONS = ['nha-pho', 'chung-cu', 'vi-tri-cao', 'van-phong'];
// Phương thức thanh toán (appmobile data.js PAYMENTS, khớp chk_payment_method).
export const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'CARD_ATM', 'VNPAY', 'CARD_INTERNATIONAL', 'GOOGLE_PAY', 'APPLE_PAY', 'PAYOS'];
// Khung giờ hẹn dài nhất (app dùng khung 2 tiếng).
// 12 giờ đổi ra mili-giây; dùng để chặn khung giờ hẹn dài quá 12 tiếng.
export const MAX_SLOT_MS = 12 * 60 * 60 * 1000;

// Khuôn danh sách dịch vụ của một đơn: ít nhất 1, nhiều nhất 10 dòng.
const bookingItemsSchema = z.array(requestItemSchema)
  .min(1, 'A request must include at least 1 service.').max(10, 'At most 10 services per request.');
// Mã voucher: mã trong ví của khách (vd. DIEM20K7QX2M9) hoặc mã công khai (vd. THO20).
// Dài 3..50 ký tự, chỉ chữ và số; không bắt buộc (bỏ trống hoặc null = không dùng voucher).
const voucherCodeSchema = z.string().trim().min(3, 'Invalid voucher code.').max(50, 'Invalid voucher code.')
  .regex(/^[A-Za-z0-9]+$/, 'Voucher code may only contain letters and digits.').optional().nullable();

// Xem trước tiền trước khi đặt (cùng cách tính với POST /customer/requests, không lưu gì).
export const quotePreviewSchema = z.object({
  // items: danh sách dịch vụ khách đang chọn.
  items: bookingItemsSchema,
  // voucher_code: mã voucher khách nhập để xem được giảm bao nhiêu.
  voucher_code: voucherCodeSchema,
// .strict(): app gửi thêm trường lạ là báo lỗi (chống nhét dữ liệu thừa).
}).strict();

// Trường đặt đơn dùng chung cho khách (app) và văn phòng đặt hộ (hotline).
const bookingFields = {
  // service_address_id: id địa chỉ đã lưu trong sổ địa chỉ (chọn cái này hoặc new_address).
  service_address_id: positiveBigIntSchema.optional().nullable(),
  // new_address: địa chỉ mới nhập tay; server lưu vào sổ địa chỉ rồi dùng cho đơn.
  new_address: newAddressSchema.optional().nullable(),
  // preferred_time: giờ bắt đầu hẹn thợ đến (đầu khung giờ).
  preferred_time: isoDateTimeSchema.optional().nullable(),
  // Cuối khung giờ hẹn (vd 08:00 -> 10:00).
  preferred_time_end: isoDateTimeSchema.optional().nullable(),
  // problem_description: khách mô tả lỗi thiết bị, tối đa 1000 ký tự.
  problem_description: z.string().trim().max(1000, 'Problem description must be at most 1000 characters.').optional().nullable(),
  // site_condition: loại nhà, chỉ nhận các giá trị trong SITE_CONDITIONS.
  site_condition: z.enum(SITE_CONDITIONS, { message: 'Invalid house type.' }).optional().nullable(),
  // preferred_payment_method: cách thanh toán khách muốn, chỉ nhận giá trị trong PAYMENT_METHODS.
  preferred_payment_method: z.enum(PAYMENT_METHODS, { message: 'Invalid payment method.' }).optional().nullable(),
  // Mã thợ khách muốn chỉ định (app: workerCode), chỉ là mong muốn, Manager quyết định.
  preferred_technician_code: z.string().trim().max(50, 'Technician code must be at most 50 characters.')
    .regex(/^[A-Za-z0-9_-]*$/, 'Technician code may only contain letters, digits, "-" and "_".').optional().nullable(),
  // items: các dịch vụ khách đặt (1..10 dòng).
  items: bookingItemsSchema,
  // voucher_code: mã giảm giá áp cho đơn (không bắt buộc).
  voucher_code: voucherCodeSchema,
};
// Thêm 2 luật chung cho mọi khuôn đặt đơn (dùng cho cả app và hotline):
// (1) phải có địa chỉ; (2) nếu gửi giờ kết thúc thì phải có giờ bắt đầu và khung giờ hợp lệ.
const withBookingRules = (schema) => schema.refine(
  // Luật 1: phải chọn địa chỉ đã lưu hoặc nhập địa chỉ mới.
  (data) => Boolean(data.service_address_id || data.new_address),
  // Báo lỗi luật 1, gắn vào trường service_address_id.
  { message: 'Please select a saved address or enter a new address.', path: ['service_address_id'] }
).refine(
  // Luật 2: kiểm tra khung giờ hẹn.
  (data) => {
    // Không gửi giờ kết thúc -> không cần kiểm tra, cho qua.
    if (!data.preferred_time_end) return true;
    // Có giờ kết thúc mà thiếu giờ bắt đầu -> sai.
    if (!data.preferred_time) return false;
    // span = độ dài khung giờ (mili-giây) = giờ kết thúc - giờ bắt đầu.
    const span = new Date(data.preferred_time_end) - new Date(data.preferred_time);
    // Hợp lệ khi kết thúc sau bắt đầu và khung không dài quá 12 tiếng.
    return span > 0 && span <= MAX_SLOT_MS;
  },
  // Báo lỗi luật 2, gắn vào trường preferred_time_end.
  { message: 'End time must be after start time (window of at most 12 hours) and preferred_time is required.', path: ['preferred_time_end'] }
);

// Khuôn đặt đơn của khách trên app (POST /customer/requests) = các trường đặt đơn + 2 luật chung.
export const createCustomerRequestSchema = withBookingRules(z.object(bookingFields));

// Văn phòng đặt hộ khách gọi hotline: khách có sẵn (customer_id) hoặc nhập tên + SĐT (tìm theo SĐT, chưa có thì tạo hồ sơ khách không tài khoản).
export const officeCreateRequestSchema = withBookingRules(z.object({
  // Lấy toàn bộ trường đặt đơn như khách trên app.
  ...bookingFields,
  // customer_id: id hồ sơ khách đã có trong hệ thống.
  customer_id: positiveBigIntSchema.optional(),
  // customer: thông tin khách mới (tên, SĐT, email) khi chưa có hồ sơ.
  customer: z.object({
    // name: tên khách, 2..200 ký tự, không có ký tự HTML.
    name: safeString(200, 'Customer name').min(2, 'Customer name must be at least 2 characters.'),
    // phone: SĐT di động Việt Nam của khách.
    phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Invalid customer phone number.'),
    // email: không bắt buộc; được đổi về chữ thường và kiểm tra đúng dạng email.
    email: z.string().trim().toLowerCase().email('Invalid email.').max(254).optional().nullable(),
  }).strict().optional(),
// .strict() chặn trường lạ; .refine bắt buộc có customer_id hoặc thông tin customer.
}).strict()).refine((d) => Boolean(d.customer_id || d.customer),
  { message: 'Select an existing customer or enter the customer name and phone.', path: ['customer'] });

// Khuôn khi khách hủy đơn (PATCH /customer/requests/:id/cancel).
export const cancelCustomerRequestSchema = z.object({
  // reason: lý do hủy bắt buộc, 3..500 ký tự (lưu vào lịch sử trạng thái và báo cho thợ).
  reason: z.string().trim().min(3, 'Cancellation reason must be at least 3 characters.').max(500, 'Cancellation reason must be at most 500 characters.'),
});

// Khuôn khi khách trả lời báo giá (POST /customer/requests/:id/quotation-decision).
export const quotationDecisionSchema = z.object({
  // REVISE = khách yêu cầu thợ báo giá lại (app: respondQuote 'revise').
  // decision: chỉ nhận APPROVED (đồng ý), REJECTED (từ chối) hoặc REVISE (báo lại).
  decision: z.enum(['APPROVED', 'REJECTED', 'REVISE'], {
    message: 'Quotation decision must be APPROVED, REJECTED or REVISE.',
  }),
  // rejection_reason: lý do từ chối / ghi chú yêu cầu báo lại, tối đa 500 ký tự, không bắt buộc.
  rejection_reason: z.string().trim().max(500, 'Rejection reason must be at most 500 characters.').optional().nullable(),
});

// Sửa địa chỉ: gửi trường nào sửa trường đó.
export const updateAddressSchema = z.object({
  // ward_code: đổi phường/xã (không bắt buộc).
  ward_code: wardCodeSchema.optional().nullable(),
  // address_text: đổi số nhà + đường / địa chỉ chữ (5..500 ký tự).
  address_text: z.string().trim().min(5, 'Address must be at least 5 characters.').max(500, 'Address must be at most 500 characters.').optional(),
  // contact_name, contact_phone: đổi tên / SĐT người liên hệ (cùng luật như lúc thêm).
  contact_name: safeString(200, 'Contact name').min(2, 'Contact name must be at least 2 characters.').optional(),
  contact_phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Invalid contact phone number.').optional(),
  // is_default: đặt / bỏ địa chỉ mặc định.
  is_default: z.boolean().optional(),
  // Tọa độ nhà (latitude/longitude).
  ...locationFields,
// .strict() chặn trường lạ; refine đầu: phải gửi ít nhất 1 trường để sửa; refine sau: vĩ độ/kinh độ đi cùng nhau.
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'No information to update.' })
  .refine(...bothCoordinates)
  // Đổi phường/xã thì gửi kèm số nhà + đường để ghép lại địa chỉ đầy đủ.
  .refine((d) => d.ward_code === undefined || d.address_text !== undefined,
    { message: 'Send address_text together with ward_code.', path: ['address_text'] });

// Khuôn cho tham số :id trên URL của địa chỉ (vd. /customer/addresses/5).
export const addressIdParamSchema = z.object({ id: positiveBigIntSchema });

// Sửa đơn khi còn chờ tiếp nhận (app: updatePendingRequest).
export const updatePendingRequestSchema = z.object({
  // preferred_time, preferred_time_end: đổi khung giờ hẹn (bắt đầu / kết thúc).
  preferred_time: isoDateTimeSchema.optional(),
  preferred_time_end: isoDateTimeSchema.optional().nullable(),
  // problem_description: sửa mô tả lỗi, tối đa 1000 ký tự.
  problem_description: z.string().trim().max(1000, 'Problem description must be at most 1000 characters.').optional().nullable(),
  // site_condition, preferred_payment_method: đổi loại nhà / cách thanh toán (chỉ nhận giá trị trong danh sách).
  site_condition: z.enum(SITE_CONDITIONS, { message: 'Invalid house type.' }).optional().nullable(),
  preferred_payment_method: z.enum(PAYMENT_METHODS, { message: 'Invalid payment method.' }).optional().nullable(),
  // preferred_technician_code: đổi mã thợ muốn chỉ định (service chặn đổi khi đơn đã có thợ).
  preferred_technician_code: z.string().trim().max(50).regex(/^[A-Za-z0-9_-]*$/, 'Technician code may only contain letters, digits, "-" and "_".').optional().nullable(),
// .strict() chặn trường lạ; refine: phải gửi ít nhất 1 trường để sửa.
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'No information to update.' });

// Khách yêu cầu bảo hành cho đơn đã hoàn thành (app: requestWarranty).
// Hỗ trợ cả payload cũ ({ note }) lẫn payload đặt lịch đầy đủ (scheduled_date, time_slot, issue_description...).
export const warrantyRequestSchema = z.object({
  // note: mô tả lỗi kiểu cũ (app cũ gửi trường này).
  note: z.string().trim().max(1000, 'Problem description must be at most 1000 characters.').optional().nullable(),
  // issue_description: mô tả lỗi kiểu mới; service ưu tiên trường này hơn note.
  issue_description: z.string().trim().max(1000, 'Issue description must be at most 1000 characters.').optional().nullable(),
  // scheduled_date: ngày hẹn bảo hành dạng YYYY-MM-DD.
  scheduled_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'scheduled_date must use YYYY-MM-DD format.').optional().nullable(),
  // time_slot: ca hẹn, vd. '08h00 - 10h00' (service kiểm tra có trong danh sách ca làm việc).
  time_slot: z.string().trim().max(30).optional().nullable(),
  // contact_phone: SĐT liên hệ cho lần bảo hành; bỏ trống thì dùng SĐT của đơn gốc.
  contact_phone: z.string().trim().regex(/^(0|\+84)[3|5|7|8|9][0-9]{8}$/, 'Invalid contact phone number.').optional().nullable(),
  // contact_address: địa chỉ cho lần bảo hành; bỏ trống thì dùng địa chỉ của đơn gốc.
  contact_address: z.string().trim().min(5, 'Contact address must be at least 5 characters.').max(500).optional().nullable(),
  // attachment_urls: tối đa 10 link ảnh/tài liệu đính kèm, mỗi link phải đúng dạng URL.
  attachment_urls: z.array(z.string().trim().url().max(1000)).max(10).optional().nullable(),
// .strict(): chặn trường lạ.
}).strict();

// Khuôn khi khách đánh giá thợ sau khi đơn xong (POST /customer/requests/:id/review).
export const customerReviewSchema = z.object({
  // rating: số sao tổng, bắt buộc, từ 1 đến 5 (z.coerce cho phép app gửi "5" dạng chuỗi).
  rating: z.coerce.number().int().min(1, 'Rating must be between 1 and 5 stars.').max(5, 'Rating must be at most 5 stars.'),
  // review_text: lời nhận xét, tối đa 1000 ký tự, không bắt buộc.
  review_text: z.string().trim().max(1000, 'Review text must be at most 1000 characters.').optional().nullable(),
  // Ba điểm phụ 1..5 sao (không bắt buộc): đúng giờ, thái độ, chuyên môn.
  punctuality_rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
  attitude_rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
  expertise_rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
});

// Lịch sử đơn của khách: lọc nhóm / trạng thái, tìm theo mã đơn, khoảng ngày tạo đơn (giờ VN).
export const customerRequestListQuerySchema = z.object({
  // status: nhóm (ALL / ACTIVE / COMPLETED / CANCELLED) hoặc một trạng thái cụ thể; không gửi thì là ALL.
  status: z.enum([
    'ALL', 'ACTIVE', 'COMPLETED', 'CANCELLED',
    'RECEIVED', 'ASSIGNED', 'IN_PROGRESS',
    'DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR', 'OUT_OF_WARRANTY', 'WARRANTY_PENDING',
    'PENDING_REVIEW', 'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'READY_FOR_ACCEPTANCE',
    'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF',
  ]).default('ALL'),
  // search (tìm mã đơn), from, to (khoảng ngày YYYY-MM-DD).
  ...historyFilterFields,
  // page: số trang, bắt đầu từ 1 (mặc định 1).
  page: z.coerce.number().int().min(1, 'Page must start from 1.').default(1),
  // limit: số đơn mỗi trang, 1..50 (mặc định 10).
  limit: z.coerce.number().int().min(1).max(50, 'Limit must be at most 50 records per page.').default(10),
// superRefine(checkDateRange): báo lỗi nếu ngày "from" nằm sau ngày "to".
}).superRefine(checkDateRange);
