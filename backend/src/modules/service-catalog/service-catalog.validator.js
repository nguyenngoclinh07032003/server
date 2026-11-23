// z (Zod): khai báo và kiểm tra hợp lệ dữ liệu đầu vào cho API quản lý/xem dịch vụ.
import { z } from "zod";
// userIdSchema: schema kiểm tra chuỗi số nguyên dương (BIGINT hợp lệ của PostgreSQL).
import { userIdSchema } from "../users/user-query.validator.js";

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
    // Chặn giá âm và kiểm tra đúng định dạng số thập phân tối đa 2 chữ số sau dấu chấm.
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
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(200).default(""),
    category_id: userIdSchema.optional(),
    is_active: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  })
  .strict();

// createServiceSchema: kiểm tra body khi tạo mới dịch vụ (bắt buộc category_id, service_name, base_price).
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

// serviceStatusSchema: kiểm tra body khi bật/tắt dịch vụ; serviceImageParamSchema: kiểm tra :id và :imageId.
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
