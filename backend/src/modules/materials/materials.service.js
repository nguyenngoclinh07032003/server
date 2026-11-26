import { z } from 'zod';
import { createMaterialsRepository } from './materials.repository.js';
import { toId } from '../../shared/utils/format.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { ID_PATTERN, parseOrThrow, parseQuery } from '../../shared/utils/validation.js';

const log = logger.child('Materials');

// ?q= tìm theo tên, không phân biệt hoa thường và dấu (vd. "gas", "ong dong").
// querySchema: chỉ cho phép tham số q (tối đa 100 ký tự), .strict() chặn tham số lạ.
const querySchema = z.object({ q: z.string().trim().max(100).optional() }).strict();
const idParamSchema = z.object({ id: z.string().regex(ID_PATTERN, 'Material ID must be a valid positive integer.') });
// Số ngày bảo hành của vật tư HRMSS: 1..3650; null = vật tư tiêu hao, không bảo hành.
// Dòng báo giá chụp số ngày này lúc thợ báo giá (material_warranty), đổi sau không ảnh hưởng đơn đã báo giá.
const warrantySchema = z.object({
  warranty_days: z.union([
    z.null(),
    z.coerce.number().int('Warranty days must be a whole number.')
      .min(1, 'Warranty days must be between 1 and 3650.').max(3650, 'Warranty days must be between 1 and 3650.'),
  ]),
}).strict();

// Bỏ dấu tiếng Việt + chữ thường để so khớp tên.
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
// toPrice: ép đơn giá NUMERIC về Number (giữ null nếu vật tư chưa niêm yết giá).
const toPrice = (v) => (v == null ? null : Number(v));
// Một vật tư trả ra ngoài. warranty_days = số ngày bảo hành linh kiện (null = không bảo hành).
const toMaterial = (m) => ({
  material_id: toId(m.material_id),
  material_name: m.material_name,
  unit_of_measure: m.unit_of_measure,
  unit_price: toPrice(m.unit_price),
  warranty_days: m.warranty_days == null ? null : Number(m.warranty_days),
});

// Bảng giá vật tư niêm yết cho khách: tên, đơn vị, giá, số ngày bảo hành. unit_price = null nghĩa là chưa niêm yết.
// Văn phòng / quản lý đặt số ngày bảo hành cho từng vật tư (trước 27/11/2026 không có API nào ghi được -> vật tư
// HRMSS không bao giờ có bảo hành linh kiện).
// createMaterialsService: nhận factory repository (mặc định thật) để dễ mock khi viết unit test.
export function createMaterialsService({ repository = createMaterialsRepository } = {}) {
  // Đọc toàn bộ vật tư rồi lọc theo q trong bộ nhớ (bảng nhỏ).
  async function list(query) {
    const { q: rawQ } = parseQuery(querySchema, query);
    const q = fold(rawQ ?? '');
    const rows = await repository().listPublic();
    const items = rows.map(toMaterial).filter((m) => !q || fold(m.material_name).includes(q));
    return { items, total: items.length, currency: 'VND' };
  }

  return {
    // GET /customer/materials (công khai).
    listPublic: list,
    // GET /office/materials — cùng dữ liệu, cho trang quản lý vật tư của web (cột "Bảo hành").
    listForOffice: list,

    // PATCH /office/materials/:id/warranty — đặt số ngày bảo hành của một vật tư HRMSS.
    async setWarrantyDays(staffId, rawId, input) {
      const { id } = parseOrThrow(idParamSchema, { id: String(rawId ?? '') }, 'Invalid material ID.', 'params');
      const { warranty_days: days } = parseOrThrow(warrantySchema, input ?? {}, 'Invalid warranty days.', 'body');
      const repo = repository();
      const found = await repo.findById(id);
      if (!found) throw new AppError(404, 'MATERIAL_NOT_FOUND', 'Material not found.');
      await repo.updateWarrantyDays(id, days);
      log.operation('UPDATE', 'material', { action: 'warranty_days', materialId: toId(id), warrantyDays: days, userId: toId(staffId) });
      return { material: toMaterial({ ...found, warranty_days: days }) };
    },
  };
}
