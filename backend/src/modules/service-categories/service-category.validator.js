// z (Zod): kiểm tra hợp lệ dữ liệu danh mục dịch vụ; userIdSchema & descriptionSchema dùng chung từ module khác.
import { z } from 'zod';
import { userIdSchema } from '../users/user-query.validator.js';
import { descriptionSchema } from '../service-catalog/service-catalog.validator.js';
// isLucideIconName: kiểm tra tên icon có tồn tại trong bộ Lucide Icons của Frontend không.
import { isLucideIconName } from '../../shared/utils/lucide-icon.js';

// categoryNameSchema: tên danh mục 1..200 ký tự, tự cắt khoảng trắng hai đầu.
const categoryNameSchema = z.string().trim().min(1).max(200);

// type_icon: mã icon riêng của app mobile (vd "may-lanh"); không nhận URL/HTML.
// Chuỗi rỗng hoặc null = không có icon.
const typeIconSchema = z
  .string()
  .trim()
  .max(50)
  .regex(/^([A-Za-z0-9][A-Za-z0-9_-]*)?$/, 'Icon name may only contain letters, digits, "-" or "_".')
  .nullable()
  .transform((value) => value || null);

// Chuỗi rỗng hoặc null = không có giá trị (FE dùng mặc định).
const emptyToNull = (value) => (typeof value === 'string' && value.trim() === '' ? null : value);

// Tên icon Lucide dạng kebab-case, phải có trong bộ icon của thư viện lucide (vd "air-vent").
const lucideIconSchema = z.preprocess(
  emptyToNull,
  z
    .string()
    .trim()
    .max(50)
    .refine(isLucideIconName, 'Icon is not in the Lucide library (use a kebab-case name, e.g. "air-vent").')
    .nullable(),
);

// Màu icon dạng hex "#rrggbb", lưu chữ thường.
const colorIconSchema = z.preprocess(
  emptyToNull,
  z
    .string()
    .trim()
    .regex(/^#[0-9A-Fa-f]{6}$/, 'Icon color must be in #RRGGBB format.')
    .transform((value) => value.toLowerCase())
    .nullable(),
);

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
    icon: lucideIconSchema.optional().default(null),
    color_icon: colorIconSchema.optional().default(null),
    is_active: z.boolean().default(true),
  })
  .strict();

// Cập nhật một phần; phải có ít nhất một trường.
export const updateCategorySchema = z
  .object({
    category_name: categoryNameSchema.optional(),
    description: descriptionSchema.optional(),
    type_icon: typeIconSchema.optional(),
    icon: lucideIconSchema.optional(),
    color_icon: colorIconSchema.optional(),
    is_active: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, 'At least one field must be provided to update.');

export const categoryStatusSchema = z.object({ is_active: z.boolean() }).strict();
