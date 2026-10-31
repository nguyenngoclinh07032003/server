import { z } from "zod";
import { userIdSchema } from "./user-query.validator.js";

const idInputSchema = z.preprocess(
  (val) => (typeof val === "number" && Number.isInteger(val) && val > 0 ? String(val) : val),
  userIdSchema,
);

const isoDateTime = z.string().datetime({ offset: true });

// Cho phép truyền trực tiếp { latitude, longitude, accuracy, location_sharing_enabled, recorded_at }
// hoặc { location_sharing_enabled: false } để tắt chia sẻ vị trí.
export const updateTechnicianLocationSchema = z
  .object({
    location_sharing_enabled: z.boolean().default(true),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    accuracy: z.number().min(0).max(100000).optional(),
    recorded_at: isoDateTime.optional(),
  })
  .strict()
  .refine(
    (data) =>
      !data.location_sharing_enabled ||
      (typeof data.latitude === "number" && typeof data.longitude === "number"),
    "Khi bật chia sẻ vị trí phải cung cấp đầy đủ latitude và longitude.",
  );

// Khoảng thời gian lọc lịch; client gửi theo múi giờ của mình (ví dụ +07:00).
export const timeRangeQuerySchema = z
  .object({
    from: isoDateTime.optional(),
    to: isoDateTime.optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || new Date(q.to) > new Date(q.from), {
    path: ["to"],
    message: "to phải sau from.",
  });

export const listAssignmentQuerySchema = z
  .object({
    from: isoDateTime.optional(),
    to: isoDateTime.optional(),
    scope: z.enum(["active", "completed", "all"]).default("all"),
  })
  .strict();

export const updateAssignmentStatusSchema = z
  .object({
    status: z.enum(["IN_PROGRESS", "COMPLETED", "CANCELLED"]),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();

export const completeAssignmentSchema = z
  .object({ completion_note: z.string().trim().max(2000).optional() })
  .strict();

// Kết quả công việc trên lượt sửa chữa; phải có ít nhất một trường.
export const workResultSchema = z
  .object({
    work_performed: z.string().trim().max(4000).optional(),
    testing_result: z.string().trim().max(4000).optional(),
    handover_result: z.string().trim().max(4000).optional(),
    remaining_work: z.string().trim().max(4000).optional(),
    follow_up_reason: z.string().trim().max(4000).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, "Phải cung cấp ít nhất một trường.");

export const createDiagnosisSchema = z
  .object({
    visit_id: idInputSchema.optional(),
    symptoms: z.string().trim().max(2000).optional(),
    findings: z.string().trim().min(5).max(4000),
    repair_recommendation: z.string().trim().max(4000).optional(),
  })
  .strict();

const quantityNumberSchema = z
  .number()
  .positive()
  .max(999999999)
  .refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6, "Tối đa 3 chữ số thập phân.");

// Số lượng tối đa 3 chữ số thập phân theo DECIMAL(12,3). Chấp nhận used_quantity hoặc quantity.
export const materialUsageSchema = z
  .object({
    material_id: idInputSchema,
    used_quantity: quantityNumberSchema.optional(),
    quantity: quantityNumberSchema.optional(),
    notes: z.string().trim().max(1000).optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict()
  .refine((d) => typeof (d.used_quantity ?? d.quantity) === "number", "Phải cung cấp used_quantity hoặc quantity.")
  .transform((d) => ({
    material_id: d.material_id,
    used_quantity: d.used_quantity ?? d.quantity,
    notes: d.notes ?? d.note,
  }));

// Đề xuất gia hạn: chưa biết thời gian kết thúc thì bỏ proposed_end. Chấp nhận reason hoặc extension_reason.
export const extensionRequestSchema = z
  .object({
    reason: z.string().trim().min(3).max(2000).optional(),
    extension_reason: z.string().trim().min(3).max(2000).optional(),
    proposed_end: isoDateTime.optional(),
  })
  .strict()
  .refine((d) => Boolean(d.reason || d.extension_reason), "Phải cung cấp lý do xin gia hạn (reason).")
  .transform((d) => ({
    reason: d.reason ?? d.extension_reason,
    proposed_end: d.proposed_end,
  }));

export const assignmentIdParamSchema = z
  .object({
    id: userIdSchema,
  })
  .strict();
