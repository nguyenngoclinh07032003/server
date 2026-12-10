import { z } from "zod";
import { userIdSchema } from "../users/user-query.validator.js";
import { pageFields } from '../../shared/utils/validation.js';

// Cho phép gửi ID dạng chuỗi ("1") hoặc số nguyên dương (1), chuẩn hóa về chuỗi.
export const idInputSchema = z.preprocess(
  (val) => (typeof val === "number" && Number.isInteger(val) && val > 0 ? String(val) : val),
  userIdSchema,
);

// DECIMAL(15,2): tối đa 13 chữ số phần nguyên, 2 chữ số thập phân; giữ dạng chuỗi để không sai số.
const basePriceSchema = z
  .union([z.number().finite(), z.string().trim().min(1)])
  .transform(String)
  .superRefine((value, ctx) => {
    if (value.startsWith("-")) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Service price must not be negative." });
    } else if (!/^\d{1,13}(\.\d{1,2})?$/.test(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Service price must be a number with at most 13 integer digits and 2 decimal places.",
      });
    }
  });

// serviceNameSchema: tên dịch vụ 1..200 ký tự, tự cắt khoảng trắng hai đầu.
const serviceNameSchema = z.string().trim().min(1).max(200);
// Số ngày bảo hành của dịch vụ (1–3650); null = dịch vụ không có bảo hành (vệ sinh, bơm ga...).
const warrantyDaysSchema = z.number().int().min(1).max(3650).nullable();
// Mô tả rỗng được lưu là NULL.
export const descriptionSchema = z.string().trim().max(5000).nullable().transform((value) => value || null);

// serviceIdParamSchema: kiểm tra tham số :id trên đường dẫn URL.
export const serviceIdParamSchema = z.object({ id: userIdSchema }).strict();

// Tìm kiếm theo tên/mô tả, lọc theo danh mục và trạng thái; từ chối trường query ngoài danh sách.
export const serviceListQuerySchema = z
  .object({
    ...pageFields({ maxPage: 1000000 }),
    search: z.string().trim().max(200).default(""),
    category_id: userIdSchema.optional(),
    is_active: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  })
  .strict();

// Tạo dịch vụ: mặc định không có bảo hành và đang bán.
export const createServiceSchema = z
  .object({
    category_id: idInputSchema,
    service_name: serviceNameSchema,
    description: descriptionSchema.optional().default(null),
    base_price: basePriceSchema,
    warranty_days: warrantyDaysSchema.optional().default(null),
    is_active: z.boolean().default(true),
  })
  .strict();

// Cập nhật một phần; phải có ít nhất một trường.
export const updateServiceSchema = z
  .object({
    category_id: idInputSchema.optional(),
    service_name: serviceNameSchema.optional(),
    description: descriptionSchema.optional(),
    base_price: basePriceSchema.optional(),
    warranty_days: warrantyDaysSchema.optional(),
    is_active: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, "At least one field must be provided to update.");

// PATCH /services/:id/status — bật / tắt dịch vụ.
export const serviceStatusSchema = z.object({ is_active: z.boolean() }).strict();

export const serviceImageParamSchema = z.object({ id: userIdSchema, imageId: userIdSchema }).strict();

// Đặt ảnh đại diện (chỉ nhận true: muốn đổi thì đặt ảnh khác làm đại diện) và/hoặc đổi thứ tự hiển thị.
export const updateServiceImageSchema = z
  .object({
    is_primary: z.literal(true).optional(),
    sort_order: z.number().int().min(0).max(1000).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, "Either is_primary or sort_order must be provided.");

// PUT /services/:id/procedure — thay toàn bộ quy trình mẫu (tối đa 30 bước, step_no = thứ tự trong mảng).
// Mảng rỗng = xóa quy trình. Giới hạn khớp ràng buộc bảng service_procedure_step và checklist của thợ (30 mục).
const procedureStepSchema = z
  .object({
    title: z.string().trim().min(1, "Step title is required.").max(200, "Step title must be at most 200 characters."),
    items: z
      .array(z.string().trim().min(1, "Checklist item must not be empty.").max(200, "Checklist item must be at most 200 characters."))
      .max(30, "At most 30 checklist items per step.")
      .default([]),
    require_photo: z.boolean().default(false),
    is_required: z.boolean().default(true),
  })
  .strict();

export const procedureStepsSchema = z
  .object({ steps: z.array(procedureStepSchema).max(30, "A procedure can have at most 30 steps.") })
  .strict();
