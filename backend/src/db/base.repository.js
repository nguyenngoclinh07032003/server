import { ormContext } from './orm-context.js';

// Repository CRUD dùng chung cho 1 bảng có model Sequelize: tìm theo khóa chính, thêm, sửa rồi đọc lại.
// Repository của module gọi base cho phần CRUD đơn giản, còn truy vấn nghiệp vụ (include, raw SQL) vẫn tự viết.
// model = tên model trong sequelize.models.js; idColumn = cột khóa chính; writable = cột được phép ghi
// (chặn mass assignment: khóa khác bị bỏ qua). context = transaction hoặc client như mọi repository
// (hoặc bộ { models, options } có sẵn, như read.repository.js — test dùng model giả).
export function createBaseRepository(context, { model, idColumn, writable }) {
  const { models, options } = context?.models ? context : ormContext(context);
  const Model = models[model];
  if (!Model || !idColumn || !writable?.length) throw new TypeError(`Invalid base repository config for ${model}`);
  const allowed = new Set(writable);
  // Chỉ giữ cột được phép ghi; undefined bị bỏ (null vẫn ghi NULL).
  const pick = (fields) => Object.fromEntries(Object.entries(fields).filter(([key, value]) => allowed.has(key) && value !== undefined));

  // Tìm theo khóa chính; where thêm điều kiện phạm vi (vd. { request_id }). forUpdate = khóa dòng (chỉ có tác dụng trong transaction).
  // Không thấy -> null.
  async function findById(id, { where = {}, forUpdate = false } = {}) {
    return Model.findOne({
      ...options, where: { ...where, [idColumn]: id }, raw: true,
      ...(forUpdate && options.transaction ? { lock: true } : {}),
    });
  }

  return {
    findById,

    // Thêm 1 dòng, trả object thường (có khóa chính DB vừa sinh).
    async insert(fields) {
      const row = await Model.create(pick(fields), { ...options });
      return row.get({ plain: true });
    },

    // Sửa theo khóa chính rồi đọc lại bản mới nhất.
    async update(id, fields) {
      await Model.update(pick(fields), { ...options, where: { [idColumn]: id } });
      return findById(id);
    },
  };
}
