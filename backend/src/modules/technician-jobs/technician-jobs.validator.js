// zod: thư viện kiểm tra dữ liệu đầu vào (đúng kiểu, đúng độ dài...) trước khi xuống service / DB.
import { z } from 'zod';
// Bộ lọc lịch sử dùng chung (tìm mã đơn, từ ngày, đến ngày) và hàm kiểm tra "từ ngày" không sau "đến ngày".
import { historyFilterFields, checkDateRange } from '../../shared/utils/history-filter.js';

// idSchema: kiểm tra mã (id) nhận từ URL / body là số nguyên dương, chống gửi id bậy (chữ, số âm, SQL...).
const idSchema = z.union([
  // Cho phép gửi dạng số: số nguyên dương, không vượt quá số lớn nhất JavaScript giữ chính xác.
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  // Hoặc dạng chuỗi chỉ gồm chữ số (1–19 chữ số, không bắt đầu bằng 0) để đọc được id BIGINT lớn.
  z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.'),
// Cuối cùng đổi về chuỗi để mọi nơi dùng chung một kiểu và không mất độ chính xác của số lớn.
]).transform(String);

// text(max, label): tạo luật cho ô chữ: cắt khoảng trắng 2 đầu, dài tối đa max ký tự, báo lỗi kèm tên ô (label).
const text = (max, label) => z.string().trim().max(max, `${label} must be at most ${max} characters.`);

// Kiểm tra :id trên URL (mã phân công hoặc mã đơn) trước khi tìm trong DB.
export const assignmentIdSchema = z.object({ id: idSchema });

// ACTIVE: đang giữ; ENDED: đã nộp biên bản hoàn thành; CANCELLED: đã trả việc / bị đổi thợ; ALL: tất cả.
// Luật cho query của GET /technician/jobs (danh sách việc của thợ).
export const jobListQuerySchema = z.object({
  // Lọc theo trạng thái phân công; không gửi thì mặc định chỉ lấy việc đang giữ (ACTIVE).
  status: z.enum(['ACTIVE', 'ENDED', 'CANCELLED', 'ALL']).default('ACTIVE'),
  // Gộp thêm các ô lọc lịch sử: search (mã đơn), from, to (ngày dạng YYYY-MM-DD).
  ...historyFilterFields,
  // page: trang thứ mấy (từ 1); z.coerce đổi chuỗi "2" trên URL thành số 2.
  page: z.coerce.number().int().min(1).default(1),
  // limit: số việc mỗi trang, tối đa 50 để tránh tải quá nặng; mặc định 20.
  limit: z.coerce.number().int().min(1).max(50).default(20),
// .strict(): gửi ô lạ không có trong danh sách -> báo lỗi; superRefine: kiểm tra from không sau to.
}).strict().superRefine(checkDateRange);

// Luật cho body POST /:id/diagnosis (thợ ghi chẩn đoán).
export const diagnosisSchema = z.object({
  // symptoms: triệu chứng thợ thấy (không bắt buộc, tối đa 1000 ký tự).
  symptoms: text(1000, 'Symptoms').optional().nullable(),
  // findings: kết luận nguyên nhân hỏng — bắt buộc, ít nhất 5 ký tự để tránh ghi qua loa.
  findings: text(2000, 'Findings').min(5, 'Findings must be at least 5 characters.'),
  // repair_recommendation: đề xuất cách sửa (không bắt buộc).
  repair_recommendation: text(2000, 'Repair recommendation').optional().nullable(),
  // needs_quotation: true = có phát sinh, đơn chuyển sang chờ báo giá; mặc định false.
  needs_quotation: z.boolean().default(false),
// .strict(): chặn các ô thừa (chống gửi kèm trường không cho phép sửa).
}).strict();

// Kiểm tra 2 mã trên URL PATCH /:id/diagnosis/:diagnosisId: mã phân công và mã bản chẩn đoán.
export const diagnosisParamsSchema = z.object({ id: idSchema, diagnosisId: idSchema });

// Sửa nội dung chẩn đoán (SUC-044): gửi trường nào sửa trường đó. Không đổi trạng thái đơn
// (needs_quotation chỉ có ở POST /:id/diagnosis).
export const updateDiagnosisSchema = z.object({
  // Các ô giống lúc ghi chẩn đoán nhưng đều không bắt buộc (sửa ô nào gửi ô đó).
  symptoms: text(1000, 'Symptoms').optional().nullable(),
  // findings nếu gửi thì vẫn phải từ 5 ký tự trở lên.
  findings: text(2000, 'Findings').min(5, 'Findings must be at least 5 characters.').optional(),
  repair_recommendation: text(2000, 'Repair recommendation').optional().nullable(),
// refine: body rỗng {} -> báo lỗi, vì phải gửi ít nhất 1 ô cần sửa.
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update.' });

// Luật cho body PATCH /:id/complete (thợ nộp biên bản hoàn thành).
export const completeVisitSchema = z.object({
  // work_performed: mô tả công việc đã làm — bắt buộc, ít nhất 5 ký tự.
  work_performed: text(2000, 'Work performed').min(5, 'Work description must be at least 5 characters.'),
  // testing_result / handover_result: kết quả chạy thử và tình trạng bàn giao (không bắt buộc).
  testing_result: text(1000, 'Testing result').optional().nullable(),
  handover_result: text(1000, 'Handover result').optional().nullable(),
  // Các mục an toàn thợ đã xác nhận (app: SAFETY_CHECKLIST_ITEMS), lưu vào repair_visit.safety_checklist.
  safety_checklist: z.array(text(200, 'Safety checklist item').min(1)).max(20, 'At most 20 checklist items.').optional(),
  // Thợ đã thu tiền mặt khi bàn giao (app: completeJob(paid)); bị từ chối nếu khách đã chọn VietQR.
  cash_collected: z.boolean().optional(),
  // customer_signature: chữ ký / xác nhận của khách (chuỗi tối đa 500 ký tự, không bắt buộc).
  customer_signature: text(500, 'Customer signature').optional().nullable(),
}).strict();

// Luật cho body POST /:id/materials (ghi vật tư đã dùng).
export const materialUsageSchema = z.object({
  // material_id: mã vật tư trong danh mục chuẩn.
  material_id: idSchema,
  // used_quantity: số lượng đã dùng, phải > 0 và tối đa 10000 (chống nhập nhầm số quá lớn).
  used_quantity: z.coerce.number().positive('Material quantity must be greater than 0.').max(10000),
  // notes: ghi chú thêm về vật tư (không bắt buộc).
  notes: text(500, 'Material notes').optional().nullable(),
}).strict();

// Luật cho MỘT dòng trong báo giá (export để test dùng lại).
export const quotationItemInputSchema = z.object({
  // item_type: loại dòng — dịch vụ, vật tư, tiền công hoặc khác.
  item_type: z.enum(['SERVICE', 'MATERIAL', 'LABOR', 'OTHER']),
  // request_service_id: dòng này gắn với dịch vụ nào trong đơn (không bắt buộc).
  request_service_id: idSchema.optional().nullable(),
  // material_id: dòng này gắn với vật tư nào trong danh mục (không bắt buộc).
  material_id: idSchema.optional().nullable(),
  // description_snapshot: tên / mô tả dòng hiện cho khách xem, 2–255 ký tự.
  description_snapshot: text(255, 'Item description').min(2, 'Item description must be at least 2 characters.'),
  // quantity: số lượng > 0, tối đa 10000.
  quantity: z.coerce.number().positive('Quantity must be greater than 0.').max(10000),
  // unit_price: đơn giá (đồng), không âm, tối đa 1 tỷ để chặn nhập nhầm.
  unit_price: z.coerce.number().min(0, 'Unit price must not be negative.').max(1e9),
  // Linh kiện thợ phải mua ngoài: khách duyệt trong báo giá, mua xong phải gắn ảnh biên lai trước khi nộp biên bản.
  external_purchase: z.boolean().optional().default(false),
// Luật 1: một dòng không được gắn cùng lúc cả dịch vụ lẫn vật tư (chỉ một trong hai).
}).refine(
  (it) => !(it.request_service_id && it.material_id),
  { message: 'Each quotation line can be linked to a service (request_service_id) or a material (material_id), not both.' }
// Luật 2: chỉ dòng vật tư (MATERIAL) hoặc khác (OTHER) mới được đánh dấu "mua ngoài".
).refine(
  (it) => !it.external_purchase || ['MATERIAL', 'OTHER'].includes(it.item_type),
  { message: 'Only MATERIAL or OTHER lines can be marked as an external purchase.', path: ['external_purchase'] }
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
  // items: danh sách dòng báo giá, ít nhất 1 dòng, tối đa 20 dòng; mỗi dòng theo luật quotationItemInputSchema.
  items: z.array(quotationItemInputSchema).min(1, 'A quotation must have at least 1 item.').max(20),
}).strict();

// ---- Hành trình, từ chối / trả việc ----
// Luật cho body bỏ qua đơn đang mở (POST /open-requests/:id/decline): chỉ có lý do, không bắt buộc.
export const reasonSchema = z.object({
  // reason: lý do bỏ qua, tối đa 500 ký tự.
  reason: text(500, 'Reason').optional().nullable(),
}).strict();

// Thợ kết luận ngoài bảo hành (app: rejectWarrantyAsOutOfWarranty).
export const outOfWarrantySchema = z.object({
  // reason: lý do ngoài bảo hành (vd. hỏng do va đập) — bắt buộc, ít nhất 5 ký tự; khách sẽ đọc lý do này.
  reason: text(500, 'Out-of-warranty reason').min(5, 'Reason must be at least 5 characters.'),
}).strict();

// Thợ hẹn tái khám (app: requestFollowUp).
export const followUpSchema = z.object({
  // reason: vì sao phải hẹn lại (vd. chờ linh kiện) — bắt buộc, ít nhất 3 ký tự.
  reason: text(500, 'Follow-up reason').min(3, 'Reason must be at least 3 characters.'),
  // remaining_work: phần việc còn lại cần làm ở lần sau (không bắt buộc).
  remaining_work: text(1000, 'Remaining work').optional().nullable(),
}).strict();

// Thợ đề nghị gia hạn khi đang sửa; proposed_end có thể chưa biết (văn phòng chốt giờ khi duyệt).
export const extensionRequestSchema = z.object({
  // reason: lý do cần thêm thời gian — bắt buộc, ít nhất 5 ký tự.
  reason: text(500, 'Extension reason').min(5, 'Reason must be at least 5 characters.'),
  // proposed_end: giờ kết thúc mới đề xuất, dạng ngày giờ ISO (có hoặc không có múi giờ), có thể bỏ trống.
  proposed_end: z.string().datetime({ offset: true }).or(z.string().datetime()).optional().nullable(),
}).strict();

// Luật cho body POST /:id/release (thợ trả việc).
export const releaseSchema = z.object({
  // reason: lý do trả việc — bắt buộc, ít nhất 3 ký tự; được ghi vào phân công (end_reason) và lịch sử trạng thái đơn.
  reason: text(500, 'Release reason').min(3, 'Release reason must be at least 3 characters.'),
}).strict();

// Luật cho body PATCH /:id/arrive (check-in tại nhà khách bằng GPS).
export const arriveSchema = z.object({
  // latitude: vĩ độ, phải nằm trong -90..90.
  latitude: z.coerce.number().min(-90, 'Invalid latitude.').max(90, 'Invalid latitude.'),
  // longitude: kinh độ, phải nằm trong -180..180.
  longitude: z.coerce.number().min(-180, 'Invalid longitude.').max(180, 'Invalid longitude.'),
  // location_accuracy: sai số GPS (mét) app báo; không gửi thì coi là 15 m.
  location_accuracy: z.coerce.number().min(0).max(10000).default(15),
}).strict();

// Cập nhật tiến độ (addProgress) hoặc chỉ ghi chú sửa chữa (addRepairNote): cần ít nhất % hoặc ghi chú.
// Không gửi % thì giữ % gần nhất của lần sửa.
export const progressSchema = z.object({
  // progress_percent: % hoàn thành, số nguyên 0–100 (không bắt buộc).
  progress_percent: z.coerce.number().int().min(0, 'Progress must be between 0 and 100.').max(100, 'Progress must be between 0 and 100.').optional(),
  // note: ghi chú tiến độ / sửa chữa (không bắt buộc).
  note: text(1000, 'Progress note').optional().nullable(),
// refine: phải có % hoặc ghi chú không rỗng; thiếu cả hai -> báo lỗi ở ô note.
}).strict().refine((d) => d.progress_percent !== undefined || (d.note && d.note.length > 0), {
  message: 'Provide a progress percentage or a note.', path: ['note'],
});

// Kiểm tra 2 mã trên URL: mã phân công (id) và mã dòng tiến độ (progressId).
export const progressParamsSchema = z.object({ id: idSchema, progressId: idSchema });

// Luật cho body PATCH /:id/progress/:progressId: chỉ sửa được nội dung ghi chú.
export const updateProgressSchema = z.object({
  // note: nội dung ghi chú mới, tối đa 1000 ký tự.
  note: text(1000, 'Progress note'),
// refine: ghi chú sau khi cắt khoảng trắng không được rỗng.
}).strict().refine((d) => d.note.length > 0, {
  message: 'Progress note cannot be empty.', path: ['note'],
});

// Khu vực nhận việc của thợ (app: techProfile.area). Tên/SĐT sửa qua /auth/me/profile.
export const workAreaSchema = z.object({
  // work_area: tên khu vực (vd. "Cầu Giấy, Hà Nội"), 2–200 ký tự.
  work_area: text(200, 'Work area').min(2, 'Work area must be at least 2 characters.'),
}).strict();

// Thợ bật / tắt nhận việc (PATCH /technician/profile/availability).
export const availabilitySchema = z.object({
  // is_accepting_jobs: bắt buộc là true / false; sai kiểu hoặc thiếu thì báo lỗi rõ ràng.
  is_accepting_jobs: z.boolean({ invalid_type_error: 'is_accepting_jobs must be true or false.', required_error: 'is_accepting_jobs is required.' }),
}).strict();

// Luật cho query GET /technician/jobs/reviews (phân trang danh sách đánh giá).
export const reviewListQuerySchema = z.object({
  // page: trang thứ mấy, mặc định 1.
  page: z.coerce.number().int().min(1).default(1),
  // limit: số đánh giá mỗi trang, tối đa 50, mặc định 20.
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

// Kiểm tra 2 mã trên URL: mã phân công (id) và mã dòng vật tư (usageId).
export const materialUsageParamsSchema = z.object({ id: idSchema, usageId: idSchema });

// ---- Các bước thực hiện ----
// Kiểm tra 2 mã trên URL: mã phân công (id) và mã bước thực hiện (stepId).
export const procedureStepParamsSchema = z.object({ id: idSchema, stepId: idSchema });

// DONE: xong bước; SKIPPED: bỏ qua bước không bắt buộc (cần ghi chú lý do); PENDING: mở lại bước để làm lại.
export const procedureStepUpdateSchema = z.object({
  // status: trạng thái mới của bước (bắt buộc).
  status: z.enum(['DONE', 'SKIPPED', 'PENDING']),
  // checked_items: các mục con thợ đã tick trong bước, tối đa 30 mục (service kiểm tra mục có thuộc bước không).
  checked_items: z.array(text(200, 'Checklist item').min(1)).max(30, 'At most 30 checklist items.').optional(),
  // measurements: các chỉ số đo dạng { tên_chỉ_số: số } (vd. { dien_ap: 220 }).
  measurements: z.record(
    // Tên chỉ số: chữ thường / số / gạch dưới, bắt đầu bằng chữ, tối đa 50 ký tự (chặn key lạ).
    z.string().regex(/^[a-z][a-z0-9_]{0,49}$/, 'Invalid measurement key.'),
    // Giá trị đo: số hữu hạn trong khoảng -1 triệu đến 1 triệu.
    z.coerce.number().finite('Measurement must be a number.').min(-1e6).max(1e6),
  ).optional(),
  // photo_ids: mã các ảnh đã tải lên để gắn vào bước, tối đa 10 ảnh.
  photo_ids: z.array(idSchema).max(10, 'At most 10 photos per step.').optional(),
  // note: ghi chú của bước (bắt buộc khi bỏ qua bước).
  note: text(1000, 'Step note').optional().nullable(),
// refine: bỏ qua bước (SKIPPED) thì phải có ghi chú giải thích lý do.
}).strict().refine((d) => d.status !== 'SKIPPED' || (d.note && d.note.length > 0), {
  message: 'Provide a note explaining why the step is skipped.', path: ['note'],
});

// Luật cho body PATCH /:id/materials/:usageId (sửa dòng vật tư đã ghi).
export const materialQuantitySchema = z.object({
  // used_quantity: số lượng mới, > 0 và tối đa 10000.
  used_quantity: z.coerce.number().positive('Material quantity must be greater than 0.').max(10000),
  // notes: ghi chú mới (không gửi thì giữ ghi chú cũ).
  notes: text(500, 'Material notes').optional().nullable(),
}).strict();

// Luật cho body PUT /technician/jobs/location (app gửi vị trí GPS định kỳ).
export const locationUpdateSchema = z.object({
  // latitude / longitude: vĩ độ -90..90, kinh độ -180..180.
  latitude: z.coerce.number().min(-90, 'Invalid latitude.').max(90, 'Invalid latitude.'),
  longitude: z.coerce.number().min(-180, 'Invalid longitude.').max(180, 'Invalid longitude.'),
  // location_accuracy: sai số GPS (mét), mặc định 10 m.
  location_accuracy: z.coerce.number().min(0).max(10000).default(10),
  // location_sharing_enabled: thợ có cho chia sẻ vị trí không; false thì server xóa tọa độ đã lưu.
  location_sharing_enabled: z.boolean().default(true),
}).strict();
