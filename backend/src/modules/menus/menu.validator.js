import { z } from 'zod';
import { bigintIdSchema } from '../roles/role.validator.js';
import { isLucideIconName } from '../../shared/utils/lucide-icon.js';
import { isSafeHttpUrl } from '../../shared/utils/security.js';

/** Sidebar vẽ được 3 tầng; tầng thứ 4 lọt khỏi khung. */
export const MENU_MAX_DEPTH = 3;

export const menuIdParamSchema = z.object({ id: bigintIdSchema }).strict();

const keySchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_.-]{0,49}$/,
  'menu_key gồm chữ thường, số, ".", "-", "_" (tối đa 50 ký tự).');
const typeSchema = z.enum(['item', 'heading', 'separator']);
const titleSchema = z.string().trim().min(1).max(100).nullable();

/**
 * Đường dẫn: trang nội bộ bắt đầu bằng "/" (React Router), hoặc link ngoài http(s) khi
 * is_external. Không nhận "javascript:", "data:"... (AGENTS.md §12.1).
 */
const pathSchema = z.string().trim().max(255)
  // "(?!\/)": "//evil.com" là URL tương đối giao thức, trình duyệt mở sang domain khác.
  .refine((value) => /^\/(?!\/)[A-Za-z0-9\-._~/:?&=%#]*$/.test(value) || isSafeHttpUrl(value),
    'Đường dẫn phải bắt đầu bằng "/" hoặc là URL http(s) hợp lệ.')
  .nullable();

const iconSchema = z.string().trim().max(100)
  .refine(isLucideIconName, 'Icon không có trong thư viện Lucide (dùng tên kebab-case, vd "layout-dashboard").')
  .nullable();
const badgeSchema = z.string().trim().min(1).max(30).nullable();
const badgeVariantSchema = z.enum(['primary', 'secondary', 'success', 'info', 'warning', 'danger', 'light', 'dark']).nullable();
const sortOrderSchema = z.number().int().min(0).max(32767);
const shortText = z.string().trim().min(1).max(50).nullable();

const fields = {
  parent_id: bigintIdSchema.nullable(),
  type: typeSchema,
  title: titleSchema,
  path: pathSchema,
  icon: iconSchema,
  badge: badgeSchema,
  badge_variant: badgeVariantSchema,
  permission_id: bigintIdSchema.nullable(),
  sort_order: sortOrderSchema,
  is_active: z.boolean(),
  is_external: z.boolean(),
  is_collapse: z.boolean(),
  collapse_title: shortText,
  expand_title: shortText,
};

export const createMenuSchema = z.object({
  menu_key: keySchema,
  type: typeSchema,
  ...Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'type').map(([key, schema]) => [key, schema.optional()])),
}).strict();

export const updateMenuSchema = z.object(
  Object.fromEntries(Object.entries(fields).map(([key, schema]) => [key, schema.optional()])),
).strict().refine((data) => Object.keys(data).length > 0, { message: 'Không có gì để sửa.' });

export const reorderMenuSchema = z.object({
  items: z.array(z.object({
    id: bigintIdSchema,
    parent_id: bigintIdSchema.nullable(),
    sort_order: sortOrderSchema,
  }).strict()).min(1).max(500),
}).strict();
