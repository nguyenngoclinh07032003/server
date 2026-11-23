// z (Zod): kiểm tra hợp lệ tham số query đầu vào (?q=).
import { z } from 'zod';
// AppError: ném lỗi HTTP có mã lỗi tường minh (400 VALIDATION_ERROR).
import { AppError } from '../../shared/utils/app-error.js';
// createMaterialsRepository: tầng truy vấn bảng hrmss.material.
import { createMaterialsRepository } from './materials.repository.js';

// ?q= tìm theo tên, không phân biệt hoa thường và dấu (vd. "gas", "ong dong").
// querySchema: chỉ cho phép tham số q (tối đa 100 ký tự), .strict() chặn tham số lạ.
const querySchema = z.object({ q: z.string().trim().max(100).optional() }).strict();

// fold: chuẩn hóa chuỗi tiếng Việt về chữ thường không dấu (NFD + xóa dấu thanh + đổi đ/Đ -> d/D) để tìm kiếm gần đúng.
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
// toId: ép BIGINT từ PostgreSQL về Number nếu an toàn, ngược lại giữ String tránh mất độ chính xác.
const toId = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : String(v));
// toPrice: ép đơn giá NUMERIC về Number (giữ null nếu vật tư chưa niêm yết giá).
const toPrice = (v) => (v == null ? null : Number(v));

// Bảng giá vật tư niêm yết cho khách: tên, đơn vị, giá. unit_price = null nghĩa là chưa niêm yết.
// createMaterialsService: nhận factory repository (mặc định thật) để dễ mock khi viết unit test.
export function createMaterialsService({ repository = createMaterialsRepository } = {}) {
  return {
    // listPublic: nhận query từ req.query, kiểm tra Zod, đọc DB rồi lọc theo tên không dấu và trả { items, total, currency }.
    async listPublic(query) {
      // Kiểm tra hợp lệ query bằng querySchema.safeParse.
      const parsed = querySchema.safeParse(query ?? {});
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid parameters.',
          parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'query', message: i.message })));
      }
      // q: từ khóa tìm kiếm đã bỏ dấu và hạ chữ thường (rỗng nếu không truyền).
      const q = fold(parsed.data.q ?? '');
      // rows: toàn bộ dòng vật tư công khai từ PostgreSQL.
      const rows = await repository().listPublic();
      // items: chuẩn hóa kiểu dữ liệu từng vật tư rồi lọc những vật tư có tên chứa từ khóa q.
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
