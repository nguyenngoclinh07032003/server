import { z } from 'zod';
import { userIdSchema } from '../users/user-query.validator.js';
import { descriptionSchema } from '../service-catalog/service-catalog.validator.js';

const categoryNameSchema = z.string().trim().min(1).max(200);

// Tên icon trong thư viện icon của FE (vd "air-vent", "ac_unit", "AirVent"); không nhận URL/HTML.
// Chuỗi rỗng hoặc null = không có icon.
const typeIconSchema = z
  .string()
  .trim()
  .max(50)
  .regex(/^([A-Za-z0-9][A-Za-z0-9_-]*)?$/, 'Tên icon chỉ gồm chữ, số, "-" hoặc "_".')
  .nullable()
  .transform((value) => value || null);

export const categoryIdParamSchema = z.object({ id: userIdSchema }).strict();

// Tìm theo tên/mô tả, lọc trạng thái; không truyền is_active thì trả cả danh mục bật và tắt.
export const categoryListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(200).default(''),
    is_active: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  })
  .strict();

export const createCategorySchema = z
  .object({
    category_name: categoryNameSchema,
    description: descriptionSchema.optional().default(null),
    type_icon: typeIconSchema.optional().default(null),
    is_active: z.boolean().default(true),
  })
  .strict();

// Cập nhật một phần; phải có ít nhất một trường.
export const updateCategorySchema = z
  .object({
    category_name: categoryNameSchema.optional(),
    description: descriptionSchema.optional(),
    type_icon: typeIconSchema.optional(),
    is_active: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, 'Phải cung cấp ít nhất một trường để cập nhật.');

export const categoryStatusSchema = z.object({ is_active: z.boolean() }).strict();
