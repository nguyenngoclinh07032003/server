import { z } from 'zod';
import { idInputSchema } from '../service-catalog/service-catalog.validator.js';

// Thay thế toàn bộ danh sách chuyên môn; [] là bỏ hết. ID trùng được gộp ở service.
export const replaceSpecialtiesSchema = z
  .object({ category_ids: z.array(idInputSchema).max(100) })
  .strict();
