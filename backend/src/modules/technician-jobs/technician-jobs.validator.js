import { z } from 'zod';

const idSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  z.string().regex(/^[1-9]\d{0,18}$/, 'ID phải là số nguyên dương hợp lệ.'),
]).transform(String);

const text = (max, label) => z.string().trim().max(max, `${label} tối đa ${max} ký tự.`);

export const assignmentIdSchema = z.object({ id: idSchema });

export const jobListQuerySchema = z.object({
  status: z.enum(['ACTIVE', 'ENDED', 'ALL']).default('ACTIVE'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

export const diagnosisSchema = z.object({
  symptoms: text(1000, 'Triệu chứng').optional().nullable(),
  findings: text(2000, 'Kết luận chẩn đoán').min(5, 'Kết luận chẩn đoán tối thiểu 5 ký tự.'),
  repair_recommendation: text(2000, 'Đề xuất sửa chữa').optional().nullable(),
  needs_quotation: z.boolean().default(false),
}).strict();

export const completeVisitSchema = z.object({
  work_performed: text(2000, 'Công việc đã làm').min(5, 'Mô tả công việc tối thiểu 5 ký tự.'),
  testing_result: text(1000, 'Kết quả chạy thử').optional().nullable(),
  handover_result: text(1000, 'Kết quả bàn giao').optional().nullable(),
}).strict();

export const materialUsageSchema = z.object({
  material_id: idSchema,
  used_quantity: z.coerce.number().positive('Số lượng vật tư phải lớn hơn 0.').max(10000),
  notes: text(500, 'Ghi chú vật tư').optional().nullable(),
}).strict();

export const quotationItemInputSchema = z.object({
  item_type: z.enum(['SERVICE', 'MATERIAL', 'LABOR', 'OTHER']),
  request_service_id: idSchema.optional().nullable(),
  material_id: idSchema.optional().nullable(),
  description_snapshot: text(255, 'Mô tả hạng mục').min(2, 'Mô tả hạng mục tối thiểu 2 ký tự.'),
  quantity: z.coerce.number().positive('Số lượng phải lớn hơn 0.').max(10000),
  unit_price: z.coerce.number().min(0, 'Đơn giá không được âm.').max(1e9),
}).refine(
  (it) => !(it.request_service_id && it.material_id),
  { message: 'Mỗi dòng báo giá chỉ được gắn với dịch vụ (request_service_id) hoặc vật tư (material_id), không gắn cả hai.' }
);

export const submitQuotationSchema = z.object({
  quotation_type: z.enum(['INITIAL', 'SUPPLEMENTAL']).default('INITIAL'),
  items: z.array(quotationItemInputSchema).min(1, 'Báo giá phải có ít nhất 1 hạng mục.').max(20),
}).strict();

export const locationUpdateSchema = z.object({
  latitude: z.coerce.number().min(-90, 'Vĩ độ không hợp lệ.').max(90, 'Vĩ độ không hợp lệ.'),
  longitude: z.coerce.number().min(-180, 'Kinh độ không hợp lệ.').max(180, 'Kinh độ không hợp lệ.'),
  location_accuracy: z.coerce.number().min(0).max(10000).default(10),
  location_sharing_enabled: z.boolean().default(true),
}).strict();
