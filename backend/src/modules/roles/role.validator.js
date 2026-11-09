import { z } from 'zod';

// ID BIGINT giữ dạng chuỗi; nhận cả số nguyên dương từ FE rồi chuẩn hóa về chuỗi.
export const bigintIdSchema = z
  .union([z.string().regex(/^\d{1,19}$/), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)])
  .transform(String)
  .refine((value) => BigInt(value) > 0n && BigInt(value) <= 9223372036854775807n, 'Invalid ID.');

export const roleIdParamSchema = z.object({ id: bigintIdSchema }).strict();

// Mã vai trò: CHỮ IN HOA, số, gạch dưới (vd KE_TOAN). Không sửa được sau khi tạo.
const roleCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Role code must contain uppercase letters, digits or "_" (2-40 characters) and start with a letter.');

const roleNameSchema = z.string().trim().min(1).max(100);
const descriptionSchema = z.string().trim().max(500).nullable();
const permissionIdsSchema = z.array(bigintIdSchema).max(500);

export const createRoleSchema = z
  .object({
    role_code: roleCodeSchema,
    role_name: roleNameSchema,
    description: descriptionSchema.optional(),
    permission_ids: permissionIdsSchema.optional(),
  })
  .strict();

export const updateRoleSchema = z
  .object({
    role_name: roleNameSchema.optional(),
    description: descriptionSchema.optional(),
  })
  .strict()
  .refine((data) => data.role_name !== undefined || data.description !== undefined, {
    message: 'At least role_name or description is required.',
  });

export const setRolePermissionsSchema = z.object({ permission_ids: permissionIdsSchema }).strict();
