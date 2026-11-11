import { z } from 'zod';
import { AppError } from '../../shared/utils/app-error.js';
import { createMaterialsRepository } from './materials.repository.js';

// ?q= tìm theo tên, không phân biệt hoa thường và dấu (vd. "gas", "ong dong").
const querySchema = z.object({ q: z.string().trim().max(100).optional() }).strict();

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
const toId = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : String(v));
const toPrice = (v) => (v == null ? null : Number(v));

// Bảng giá vật tư niêm yết cho khách: tên, đơn vị, giá. unit_price = null nghĩa là chưa niêm yết.
export function createMaterialsService({ repository = createMaterialsRepository } = {}) {
  return {
    async listPublic(query) {
      const parsed = querySchema.safeParse(query ?? {});
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid parameters.',
          parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'query', message: i.message })));
      }
      const q = fold(parsed.data.q ?? '');
      const rows = await repository().listPublic();
      const items = rows
        .map((m) => ({
          material_id: toId(m.material_id),
          material_name: m.material_name,
          unit_of_measure: m.unit_of_measure,
          unit_price: toPrice(m.unit_price),
        }))
        .filter((m) => !q || fold(m.material_name).includes(q));
      return { items, total: items.length, currency: 'VND' };
    },
  };
}
