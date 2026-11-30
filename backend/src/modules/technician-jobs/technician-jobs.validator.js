import { z } from 'zod';
import { idParam, isoDateTime, pageFields } from '../../shared/utils/validation.js';
import { historyFilterFields, checkDateRange } from '../../shared/utils/history-filter.js';

// Id nhận số nguyên dương hoặc chuỗi số, luôn chuyển về chuỗi.
const idSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  idParam,
// Cuối cùng đổi về chuỗi để mọi nơi dùng chung một kiểu và không mất độ chính xác của số lớn.
]).transform(String);

// Chuỗi đã trim, tối đa max ký tự; label dùng trong thông báo lỗi.
const text = (max, label) => z.string().trim().max(max, `${label} tối đa ${max} ký tự.`);

// Kiểm tra :id trên URL (mã phân công hoặc mã đơn) trước khi tìm trong DB.
export const assignmentIdSchema = z.object({ id: idSchema });

// ACTIVE: đang giữ; ENDED: đã nộp biên bản hoàn thành; CANCELLED: đã trả việc / bị đổi thợ; ALL: tất cả.
// Luật cho query của GET /technician/jobs (danh sách việc của thợ).
export const jobListQuerySchema = z.object({
  status: z.enum(['ACTIVE', 'ENDED', 'CANCELLED', 'ALL']).default('ACTIVE'),
  ...historyFilterFields,
  ...pageFields({ maxLimit: 50 }),
// .strict(): gửi ô lạ không có trong danh sách -> báo lỗi; superRefine: kiểm tra from không sau to.
}).strict().superRefine(checkDateRange);

// Luật cho body POST /:id/diagnosis (thợ ghi chẩn đoán).
export const diagnosisSchema = z.object({
  symptoms: text(1000, 'Triệu chứng').optional().nullable(),
  findings: text(2000, 'Kết quả kiểm tra').min(5, 'Kết quả kiểm tra phải có ít nhất 5 ký tự.'),
  repair_recommendation: text(2000, 'Đề xuất sửa chữa').optional().nullable(),
  needs_quotation: z.boolean().default(false),
// .strict(): chặn các ô thừa (chống gửi kèm trường không cho phép sửa).
}).strict();

// Kiểm tra 2 mã trên URL PATCH /:id/diagnosis/:diagnosisId: mã phân công và mã bản chẩn đoán.
export const diagnosisParamsSchema = z.object({ id: idSchema, diagnosisId: idSchema });

// Sửa nội dung chẩn đoán (SUC-044): gửi trường nào sửa trường đó. Không đổi trạng thái đơn
// (needs_quotation chỉ có ở POST /:id/diagnosis).
export const updateDiagnosisSchema = z.object({
  symptoms: text(1000, 'Triệu chứng').optional().nullable(),
  findings: text(2000, 'Kết quả kiểm tra').min(5, 'Kết quả kiểm tra phải có ít nhất 5 ký tự.').optional(),
  repair_recommendation: text(2000, 'Đề xuất sửa chữa').optional().nullable(),
// refine: body rỗng {} -> báo lỗi, vì phải gửi ít nhất 1 ô cần sửa.
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'Bạn hãy gửi ít nhất một trường cần sửa.' });

// Luật cho body PATCH /:id/complete (thợ nộp biên bản hoàn thành).
export const completeVisitSchema = z.object({
  work_performed: text(2000, 'Công việc đã làm').min(5, 'Mô tả công việc phải có ít nhất 5 ký tự.'),
  testing_result: text(1000, 'Kết quả chạy thử').optional().nullable(),
  handover_result: text(1000, 'Kết quả bàn giao').optional().nullable(),
  // Các mục an toàn thợ đã xác nhận (app: SAFETY_CHECKLIST_ITEMS), lưu vào repair_visit.safety_checklist.
  safety_checklist: z.array(text(200, 'Mục kiểm tra an toàn').min(1)).max(20, 'Tối đa 20 mục kiểm tra.').optional(),
  // Thợ đã thu tiền mặt khi bàn giao (app: completeJob(paid)); bị từ chối nếu khách đã chọn VietQR.
  cash_collected: z.boolean().optional(),
  customer_signature: text(500, 'Chữ ký khách hàng').optional().nullable(),
}).strict();

// Luật cho body POST /:id/materials (ghi vật tư đã dùng).
export const materialUsageSchema = z.object({
  material_id: idSchema,
  used_quantity: z.coerce.number().positive('Số lượng vật tư phải lớn hơn 0.').max(10000),
  notes: text(500, 'Ghi chú vật tư').optional().nullable(),
}).strict();

// Luật cho MỘT dòng trong báo giá (export để test dùng lại).
export const quotationItemInputSchema = z.object({
  item_type: z.enum(['SERVICE', 'MATERIAL', 'LABOR', 'OTHER']),
  request_service_id: idSchema.optional().nullable(),
  material_id: idSchema.optional().nullable(),
  description_snapshot: text(255, 'Mô tả dòng báo giá').min(2, 'Mô tả dòng báo giá phải có ít nhất 2 ký tự.'),
  quantity: z.coerce.number().positive('Số lượng phải lớn hơn 0.').max(10000),
  unit_price: z.coerce.number().min(0, 'Đơn giá không được âm.').max(1e9),
  // Linh kiện thợ phải mua ngoài: khách duyệt trong báo giá, mua xong phải gắn ảnh biên lai trước khi nộp biên bản.
  external_purchase: z.boolean().optional().default(false),
  // Bảo hành linh kiện (material_warranty): vật tư HRMSS tự lấy số ngày từ danh mục; linh kiện mua ngoài thợ nhập
  // số ngày + mã bảo hành hãng theo phiếu bảo hành. Số serial (nếu có) cho dòng MATERIAL / OTHER.
  warranty_days: z.coerce.number().int('Số ngày bảo hành phải là số nguyên.').min(1).max(3650).optional().nullable(),
  external_warranty_code: text(100, 'Mã bảo hành hãng').min(1).optional().nullable(),
  serial_number: text(100, 'Số serial').min(1).optional().nullable(),
}).refine(
  (it) => !(it.request_service_id && it.material_id),
  { message: 'Mỗi dòng báo giá chỉ được gắn với dịch vụ (request_service_id) hoặc vật tư (material_id), không được cả hai.' }
// Luật 2: chỉ dòng vật tư (MATERIAL) hoặc khác (OTHER) mới được đánh dấu "mua ngoài".
).refine(
  (it) => !it.external_purchase || ['MATERIAL', 'OTHER'].includes(it.item_type),
  { message: 'Chỉ dòng MATERIAL hoặc OTHER mới được đánh dấu mua ngoài.', path: ['external_purchase'] }
).refine(
  (it) => it.external_purchase || (it.warranty_days == null && it.external_warranty_code == null),
  { message: 'Số ngày bảo hành và mã bảo hành hãng chỉ dành cho linh kiện mua ngoài; linh kiện HRMSS dùng bảo hành theo danh mục.', path: ['warranty_days'] }
).refine(
  (it) => it.external_warranty_code == null || it.warranty_days != null,
  { message: 'Phải nhập số ngày bảo hành khi có mã bảo hành hãng.', path: ['warranty_days'] }
).refine(
  (it) => it.serial_number == null || ['MATERIAL', 'OTHER'].includes(it.item_type),
  { message: 'Chỉ dòng MATERIAL hoặc OTHER mới được có số serial.', path: ['serial_number'] }
);

// Gắn ảnh biên lai (tải bằng POST /uploads với job_id) cho dòng linh kiện mua ngoài.
// attachment_id: mã ảnh đã tải lên; .strict() chặn ô thừa.
export const receiptSchema = z.object({ attachment_id: idSchema }).strict();
// Kiểm tra 2 mã trên URL: mã phân công (id) và mã dòng báo giá (itemId).
export const quotationItemParamsSchema = z.object({ id: idSchema, itemId: idSchema });

// Luật cho body POST /:id/quotation (thợ gửi báo giá).
export const submitQuotationSchema = z.object({
  // Không bắt buộc: server tự xác định (trước khi xuất phát = INITIAL, sau check-in = SUPPLEMENTAL).
  // Gửi lên thì phải khớp, để app không hiểu nhầm báo giá thay thế giá đã đặt hay cộng thêm.
  quotation_type: z.enum(['INITIAL', 'SUPPLEMENTAL']).optional(),
  // Chẩn đoán tại nhà có thể gửi cùng báo giá để tránh một round trip tuần tự; vẫn kiểm tra theo diagnosisSchema.
  diagnosis: diagnosisSchema.pick({ symptoms: true, findings: true, repair_recommendation: true }).optional(),
  items: z.array(quotationItemInputSchema).min(1, 'Báo giá phải có ít nhất 1 dòng.').max(20),
}).strict();

// ---- Hành trình, từ chối / trả việc ----
// Luật cho body bỏ qua đơn đang mở (POST /open-requests/:id/decline): chỉ có lý do, không bắt buộc.
export const reasonSchema = z.object({
  reason: text(500, 'Lý do').optional().nullable(),
}).strict();

// Thợ kết luận ngoài bảo hành (app: rejectWarrantyAsOutOfWarranty).
export const outOfWarrantySchema = z.object({
  reason: text(500, 'Lý do ngoài bảo hành').min(5, 'Lý do phải có ít nhất 5 ký tự.'),
}).strict();

// Thợ hẹn tái khám (app: requestFollowUp).
export const followUpSchema = z.object({
  reason: text(500, 'Lý do hẹn sửa tiếp').min(3, 'Lý do phải có ít nhất 3 ký tự.'),
  remaining_work: text(1000, 'Phần việc còn lại').optional().nullable(),
}).strict();

// Thợ đề nghị gia hạn khi đang sửa; proposed_end có thể chưa biết (văn phòng chốt giờ khi duyệt).
export const extensionRequestSchema = z.object({
  reason: text(500, 'Lý do gia hạn').min(5, 'Lý do phải có ít nhất 5 ký tự.'),
  proposed_end: isoDateTime.optional().nullable(),
}).strict();

// Thợ phụ báo xong phần việc (ghi chú tùy chọn).
export const finishPartSchema = z.object({
  note: text(1000, 'Ghi chú hoàn thành').optional().nullable(),
}).strict();

// Khách không có app đồng ý báo giá tại chỗ: 1..5 ảnh báo giá có chữ ký khách (tải qua POST /uploads kèm job_id).
export const onSiteApprovalSchema = z.object({
  photo_ids: z.array(idSchema).min(1, 'Bạn hãy đính kèm ít nhất một ảnh báo giá có chữ ký.').max(5, 'Tối đa 5 ảnh.'),
  note: text(500, 'Ghi chú').optional().nullable(),
}).strict();

export const releaseSchema = z.object({
  reason: text(500, 'Lý do trả việc').min(3, 'Lý do trả việc phải có ít nhất 3 ký tự.'),
}).strict();

// Luật cho body PATCH /:id/arrive (check-in tại nhà khách bằng GPS).
export const arriveSchema = z.object({
  latitude: z.coerce.number().min(-90, 'Vĩ độ không hợp lệ.').max(90, 'Vĩ độ không hợp lệ.'),
  longitude: z.coerce.number().min(-180, 'Kinh độ không hợp lệ.').max(180, 'Kinh độ không hợp lệ.'),
  location_accuracy: z.coerce.number().min(0).max(10000).default(15),
}).strict();

// Cập nhật tiến độ (addProgress) hoặc chỉ ghi chú sửa chữa (addRepairNote): cần ít nhất % hoặc ghi chú.
// Không gửi % thì giữ % gần nhất của lần sửa.
export const progressSchema = z.object({
  progress_percent: z.coerce.number().int().min(0, 'Tiến độ phải từ 0 đến 100.').max(100, 'Tiến độ phải từ 0 đến 100.').optional(),
  note: text(1000, 'Ghi chú tiến độ').optional().nullable(),
// refine: phải có % hoặc ghi chú không rỗng; thiếu cả hai -> báo lỗi ở ô note.
}).strict().refine((d) => d.progress_percent !== undefined || (d.note && d.note.length > 0), {
  message: 'Bạn hãy nhập phần trăm tiến độ hoặc ghi chú.', path: ['note'],
});

// Kiểm tra 2 mã trên URL: mã phân công (id) và mã dòng tiến độ (progressId).
export const progressParamsSchema = z.object({ id: idSchema, progressId: idSchema });

// Luật cho body PATCH /:id/progress/:progressId: chỉ sửa được nội dung ghi chú.
export const updateProgressSchema = z.object({
  note: text(1000, 'Ghi chú tiến độ'),
// refine: ghi chú sau khi cắt khoảng trắng không được rỗng.
}).strict().refine((d) => d.note.length > 0, {
  message: 'Ghi chú tiến độ không được để trống.', path: ['note'],
});

// Khu vực nhận việc của thợ (app: techProfile.area). Tên/SĐT sửa qua /auth/me/profile.
export const workAreaSchema = z.object({
  work_area: text(200, 'Khu vực làm việc').min(2, 'Khu vực làm việc phải có ít nhất 2 ký tự.'),
}).strict();

// Thợ bật / tắt nhận việc (PATCH /technician/profile/availability).
export const availabilitySchema = z.object({
  is_accepting_jobs: z.boolean({ invalid_type_error: 'Trạng thái nhận việc phải là bật hoặc tắt.', required_error: 'Thiếu trạng thái nhận việc.' }),
}).strict();

// Luật cho query GET /technician/jobs/reviews (phân trang danh sách đánh giá).
export const reviewListQuerySchema = z.object({
  ...pageFields({ maxLimit: 50 }),
}).strict();

// Kiểm tra 2 mã trên URL: mã phân công (id) và mã dòng vật tư (usageId).
export const materialUsageParamsSchema = z.object({ id: idSchema, usageId: idSchema });

// ---- Các bước thực hiện ----
// Kiểm tra 2 mã trên URL: mã phân công (id) và mã bước thực hiện (stepId).
export const procedureStepParamsSchema = z.object({ id: idSchema, stepId: idSchema });

// DONE: xong bước; SKIPPED: bỏ qua bước không bắt buộc (cần ghi chú lý do); PENDING: mở lại bước để làm lại.
export const procedureStepUpdateSchema = z.object({
  status: z.enum(['DONE', 'SKIPPED', 'PENDING']),
  checked_items: z.array(text(200, 'Mục kiểm tra').min(1)).max(30, 'Tối đa 30 mục kiểm tra.').optional(),
  photo_ids: z.array(idSchema).max(10, 'Mỗi bước tối đa 10 ảnh.').optional(),
  note: text(1000, 'Ghi chú bước').optional().nullable(),
// refine: bỏ qua bước (SKIPPED) thì phải có ghi chú giải thích lý do.
}).strict().refine((d) => d.status !== 'SKIPPED' || (d.note && d.note.length > 0), {
  message: 'Bạn hãy ghi chú lý do bỏ qua bước.', path: ['note'],
});

// Luật cho body PATCH /:id/materials/:usageId (sửa dòng vật tư đã ghi).
export const materialQuantitySchema = z.object({
  used_quantity: z.coerce.number().positive('Số lượng vật tư phải lớn hơn 0.').max(10000),
  notes: text(500, 'Ghi chú vật tư').optional().nullable(),
}).strict();

// Luật cho body PUT /technician/jobs/location (app gửi vị trí GPS định kỳ).
export const locationUpdateSchema = z.object({
  latitude: z.coerce.number().min(-90, 'Vĩ độ không hợp lệ.').max(90, 'Vĩ độ không hợp lệ.'),
  longitude: z.coerce.number().min(-180, 'Kinh độ không hợp lệ.').max(180, 'Kinh độ không hợp lệ.'),
  location_accuracy: z.coerce.number().min(0).max(10000).default(10),
  location_sharing_enabled: z.boolean().default(true),
}).strict();
