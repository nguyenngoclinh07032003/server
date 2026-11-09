import { z } from 'zod';

const idSchema = z.union([
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.'),
]).transform(String);

const text = (max, label) => z.string().trim().max(max, `${label} must be at most ${max} characters.`);

export const assignmentIdSchema = z.object({ id: idSchema });

export const jobListQuerySchema = z.object({
  status: z.enum(['ACTIVE', 'ENDED', 'ALL']).default('ACTIVE'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

export const diagnosisSchema = z.object({
  symptoms: text(1000, 'Symptoms').optional().nullable(),
  findings: text(2000, 'Findings').min(5, 'Findings must be at least 5 characters.'),
  repair_recommendation: text(2000, 'Repair recommendation').optional().nullable(),
  needs_quotation: z.boolean().default(false),
}).strict();

export const completeVisitSchema = z.object({
  work_performed: text(2000, 'Work performed').min(5, 'Work description must be at least 5 characters.'),
  testing_result: text(1000, 'Testing result').optional().nullable(),
  handover_result: text(1000, 'Handover result').optional().nullable(),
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
}).refine(
  (it) => !(it.request_service_id && it.material_id),
  { message: 'Each quotation line can be linked to a service (request_service_id) or a material (material_id), not both.' }
);

export const submitQuotationSchema = z.object({
  quotation_type: z.enum(['INITIAL', 'SUPPLEMENTAL']).default('INITIAL'),
  items: z.array(quotationItemInputSchema).min(1, 'A quotation must have at least 1 item.').max(20),
}).strict();

// ---- Hành trình & uy tín (appmobile store.js / techPolicy.js) ----
export const onlineSchema = z.object({
  is_online: z.boolean({ message: 'is_online must be true or false.' }),
}).strict();

export const reasonSchema = z.object({
  reason: text(500, 'Reason').optional().nullable(),
}).strict();

export const releaseSchema = z.object({
  reason: text(500, 'Release reason').min(3, 'Release reason must be at least 3 characters.'),
}).strict();

export const arriveSchema = z.object({
  latitude: z.coerce.number().min(-90, 'Invalid latitude.').max(90, 'Invalid latitude.'),
  longitude: z.coerce.number().min(-180, 'Invalid longitude.').max(180, 'Invalid longitude.'),
  location_accuracy: z.coerce.number().min(0).max(10000).default(15),
}).strict();

export const verifyQrSchema = z.object({
  qr_code: z.string().trim().min(4, 'Invalid QR code.').max(100, 'Invalid QR code.'),
}).strict();

export const progressSchema = z.object({
  progress_percent: z.coerce.number().int().min(0, 'Progress must be between 0 and 100.').max(100, 'Progress must be between 0 and 100.'),
  note: text(1000, 'Progress note').optional().nullable(),
}).strict();

export const materialUsageParamsSchema = z.object({ id: idSchema, usageId: idSchema });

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
