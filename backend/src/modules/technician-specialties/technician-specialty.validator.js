import { z } from 'zod';
import { userIdSchema } from '../users/user-query.validator.js';
import { idInputSchema } from '../service-catalog/service-catalog.validator.js';

export const technicianIdParamSchema = z.object({ user_id: userIdSchema }).strict();

// Thay thế toàn bộ danh sách chuyên môn; [] là bỏ hết. ID trùng được gộp ở service.
export const replaceSpecialtiesSchema = z
  .object({ category_ids: z.array(idInputSchema).max(100) })
  .strict();
