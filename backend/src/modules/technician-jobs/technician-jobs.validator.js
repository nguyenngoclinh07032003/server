import { z } from 'zod';
import { historyFilterFields, checkDateRange } from '../../shared/utils/history-filter.js';

const idSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.'),
]).transform(String);

const text = (max, label) => z.string().trim().max(max, `${label} must be at most ${max} characters.`);

export const assignmentIdSchema = z.object({ id: idSchema });

// ACTIVE: đang giữ; ENDED: đã nộp biên bản hoàn thành; CANCELLED: đã trả việc / bị đổi thợ; ALL: tất cả.
export const jobListQuerySchema = z.object({
  status: z.enum(['ACTIVE', 'ENDED', 'CANCELLED', 'ALL']).default('ACTIVE'),
  ...historyFilterFields,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict().superRefine(checkDateRange);

export const diagnosisSchema = z.object({
  symptoms: text(1000, 'Symptoms').optional().nullable(),
  findings: text(2000, 'Findings').min(5, 'Findings must be at least 5 characters.'),
  repair_recommendation: text(2000, 'Repair recommendation').optional().nullable(),
  needs_quotation: z.boolean().default(false),
}).strict();

export const diagnosisParamsSchema = z.object({ id: idSchema, diagnosisId: idSchema });

// Sửa nội dung chẩn đoán (SUC-044): gửi trường nào sửa trường đó. Không đổi trạng thái đơn
// (needs_quotation chỉ có ở POST /:id/diagnosis).
export const updateDiagnosisSchema = z.object({
  symptoms: text(1000, 'Symptoms').optional().nullable(),
  findings: text(2000, 'Findings').min(5, 'Findings must be at least 5 characters.').optional(),
  repair_recommendation: text(2000, 'Repair recommendation').optional().nullable(),
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update.' });

export const completeVisitSchema = z.object({
  work_performed: text(2000, 'Work performed').min(5, 'Work description must be at least 5 characters.'),
  testing_result: text(1000, 'Testing result').optional().nullable(),
  handover_result: text(1000, 'Handover result').optional().nullable(),
  // Các mục an toàn thợ đã xác nhận (app: SAFETY_CHECKLIST_ITEMS), lưu vào repair_visit.safety_checklist.
  safety_checklist: z.array(text(200, 'Safety checklist item').min(1)).max(20, 'At most 20 checklist items.').optional(),
  // Thợ đã thu tiền mặt khi bàn giao (app: completeJob(paid)); bị từ chối nếu khách đã chọn VietQR.
  cash_collected: z.boolean().optional(),
  customer_signature: text(500, 'Customer signature').optional().nullable(),
}).strict();

export const materialUsageSchema = z.object({
  material_id: idSchema,
  used_quantity: z.coerce.number().positive('Material quantity must be greater than 0.').max(10000),
  notes: text(500, 'Material notes').optional().nullable(),
}).strict();

export const quotationItemInputSchema = z.object({
  item_type: z.enum(['SERVICE', 'MATERIAL', 'LABOR', 'OTHER']),
  request_service_id: idSchema.optional().nullable(),
  material_id: idSchema.optional().nullable(),
  description_snapshot: text(255, 'Item description').min(2, 'Item description must be at least 2 characters.'),
  quantity: z.coerce.number().positive('Quantity must be greater than 0.').max(10000),
  unit_price: z.coerce.number().min(0, 'Unit price must not be negative.').max(1e9),
  // Linh kiện thợ phải mua ngoài: khách duyệt trong báo giá, mua xong phải gắn ảnh biên lai trước khi nộp biên bản.
  external_purchase: z.boolean().optional().default(false),
}).refine(
  (it) => !(it.request_service_id && it.material_id),
  { message: 'Each quotation line can be linked to a service (request_service_id) or a material (material_id), not both.' }
).refine(
  (it) => !it.external_purchase || ['MATERIAL', 'OTHER'].includes(it.item_type),
  { message: 'Only MATERIAL or OTHER lines can be marked as an external purchase.', path: ['external_purchase'] }
);

// Gắn ảnh biên lai (tải bằng POST /uploads với job_id) cho dòng linh kiện mua ngoài.
export const receiptSchema = z.object({ attachment_id: idSchema }).strict();
export const quotationItemParamsSchema = z.object({ id: idSchema, itemId: idSchema });

export const submitQuotationSchema = z.object({
  // Không bắt buộc: server tự xác định (trước khi xuất phát = INITIAL, sau check-in = SUPPLEMENTAL).
  // Gửi lên thì phải khớp, để app không hiểu nhầm báo giá thay thế giá đã đặt hay cộng thêm.
  quotation_type: z.enum(['INITIAL', 'SUPPLEMENTAL']).optional(),
  items: z.array(quotationItemInputSchema).min(1, 'A quotation must have at least 1 item.').max(20),
}).strict();

// ---- Hành trình, từ chối / trả việc ----
export const reasonSchema = z.object({
  reason: text(500, 'Reason').optional().nullable(),
}).strict();

// Thợ kết luận ngoài bảo hành (app: rejectWarrantyAsOutOfWarranty).
export const outOfWarrantySchema = z.object({
  reason: text(500, 'Out-of-warranty reason').min(5, 'Reason must be at least 5 characters.'),
}).strict();

// Thợ hẹn tái khám (app: requestFollowUp).
export const followUpSchema = z.object({
  reason: text(500, 'Follow-up reason').min(3, 'Reason must be at least 3 characters.'),
  remaining_work: text(1000, 'Remaining work').optional().nullable(),
}).strict();

// Thợ đề nghị gia hạn khi đang sửa; proposed_end có thể chưa biết (văn phòng chốt giờ khi duyệt).
export const extensionRequestSchema = z.object({
  reason: text(500, 'Extension reason').min(5, 'Reason must be at least 5 characters.'),
  proposed_end: z.string().datetime({ offset: true }).or(z.string().datetime()).optional().nullable(),
}).strict();

export const releaseSchema = z.object({
  reason: text(500, 'Release reason').min(3, 'Release reason must be at least 3 characters.'),
}).strict();

export const arriveSchema = z.object({
  latitude: z.coerce.number().min(-90, 'Invalid latitude.').max(90, 'Invalid latitude.'),
  longitude: z.coerce.number().min(-180, 'Invalid longitude.').max(180, 'Invalid longitude.'),
  location_accuracy: z.coerce.number().min(0).max(10000).default(15),
}).strict();

// Cập nhật tiến độ (addProgress) hoặc chỉ ghi chú sửa chữa (addRepairNote): cần ít nhất % hoặc ghi chú.
// Không gửi % thì giữ % gần nhất của lần sửa.
export const progressSchema = z.object({
  progress_percent: z.coerce.number().int().min(0, 'Progress must be between 0 and 100.').max(100, 'Progress must be between 0 and 100.').optional(),
  note: text(1000, 'Progress note').optional().nullable(),
}).strict().refine((d) => d.progress_percent !== undefined || (d.note && d.note.length > 0), {
  message: 'Provide a progress percentage or a note.', path: ['note'],
});

export const progressParamsSchema = z.object({ id: idSchema, progressId: idSchema });

export const updateProgressSchema = z.object({
  note: text(1000, 'Progress note'),
}).strict().refine((d) => d.note.length > 0, {
  message: 'Progress note cannot be empty.', path: ['note'],
});

// Khu vực nhận việc của thợ (app: techProfile.area). Tên/SĐT sửa qua /auth/me/profile.
export const workAreaSchema = z.object({
  work_area: text(200, 'Work area').min(2, 'Work area must be at least 2 characters.'),
}).strict();

// Thợ bật / tắt nhận việc (PATCH /technician/profile/availability).
export const availabilitySchema = z.object({
  is_accepting_jobs: z.boolean({ invalid_type_error: 'is_accepting_jobs must be true or false.', required_error: 'is_accepting_jobs is required.' }),
}).strict();

export const reviewListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

export const materialUsageParamsSchema = z.object({ id: idSchema, usageId: idSchema });

// ---- Các bước thực hiện ----
export const procedureStepParamsSchema = z.object({ id: idSchema, stepId: idSchema });

// DONE: xong bước; SKIPPED: bỏ qua bước không bắt buộc (cần ghi chú lý do); PENDING: mở lại bước để làm lại.
export const procedureStepUpdateSchema = z.object({
  status: z.enum(['DONE', 'SKIPPED', 'PENDING']),
  checked_items: z.array(text(200, 'Checklist item').min(1)).max(30, 'At most 30 checklist items.').optional(),
  measurements: z.record(
    z.string().regex(/^[a-z][a-z0-9_]{0,49}$/, 'Invalid measurement key.'),
    z.coerce.number().finite('Measurement must be a number.').min(-1e6).max(1e6),
  ).optional(),
  photo_ids: z.array(idSchema).max(10, 'At most 10 photos per step.').optional(),
  note: text(1000, 'Step note').optional().nullable(),
}).strict().refine((d) => d.status !== 'SKIPPED' || (d.note && d.note.length > 0), {
  message: 'Provide a note explaining why the step is skipped.', path: ['note'],
});

export const materialQuantitySchema = z.object({
  used_quantity: z.coerce.number().positive('Material quantity must be greater than 0.').max(10000),
  notes: text(500, 'Material notes').optional().nullable(),
}).strict();

export const locationUpdateSchema = z.object({
  latitude: z.coerce.number().min(-90, 'Invalid latitude.').max(90, 'Invalid latitude.'),
  longitude: z.coerce.number().min(-180, 'Invalid longitude.').max(180, 'Invalid longitude.'),
  location_accuracy: z.coerce.number().min(0).max(10000).default(10),
  location_sharing_enabled: z.boolean().default(true),
}).strict();
