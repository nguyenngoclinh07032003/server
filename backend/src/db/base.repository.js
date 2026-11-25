import { Transaction, literal } from 'sequelize';
import { ormContext } from './orm-context.js';

// Kiểu khóa dòng được phép (SELECT ... FOR <kiểu>).
const LOCKS = Object.freeze({ UPDATE: Transaction.LOCK.UPDATE, NO_KEY_UPDATE: Transaction.LOCK.NO_KEY_UPDATE, SHARE: Transaction.LOCK.SHARE });
// Thời điểm hiện tại theo giờ DB (UTC), giống DEFAULT của cột updated_at trong schema.
const DB_NOW_UTC = "statement_timestamp() AT TIME ZONE 'UTC'";

// Repository CRUD dùng chung cho 1 bảng có model Sequelize: tìm theo khóa chính, thêm, sửa.
// Repository của module gọi base cho phần CRUD đơn giản, còn truy vấn nghiệp vụ (include, raw SQL) vẫn tự viết.
// model = tên model trong sequelize.models.js; idColumn = cột khóa chính; writable = cột được phép ghi
// (chặn mass assignment: khóa khác bị bỏ qua; bỏ trống = chỉ đọc). context = transaction hoặc client như mọi repository
// (hoặc bộ { models, options } có sẵn, như read.repository.js — test dùng model giả).
// Tùy chọn (mặc định giữ hành vi cũ):
//  - attributes: cột findById đọc ra (mặc định mọi cột) — tránh đọc thừa dữ liệu, nhất là PII.
//  - lock: kiểu khóa khi findById(..., { forUpdate: true }): 'UPDATE' (mặc định) | 'NO_KEY_UPDATE' | 'SHARE'.
//  - touchUpdatedAt: update tự ghi updated_at = giờ DB (bảng không có trigger updated_at).
export function createBaseRepository(context, { model, idColumn, writable, attributes, lock = 'UPDATE', touchUpdatedAt = false }) {
  const { models, options } = context?.models ? context : ormContext(context);
  const Model = models[model];
  // Không khai writable = repository chỉ đọc (insert / update báo lỗi); khai mảng rỗng là cấu hình sai.
  if (!Model || !idColumn || (writable && !writable.length) || !LOCKS[lock]) throw new TypeError(`Invalid base repository config for ${model}`);
  const allowed = new Set(writable ?? []);
  const assertWritable = () => {
    if (!writable) throw new TypeError(`Base repository for ${model} is read-only`);
  };
  // Chỉ giữ cột được phép ghi; undefined bị bỏ (null vẫn ghi NULL).
  const pick = (fields) => Object.fromEntries(Object.entries(fields).filter(([key, value]) => allowed.has(key) && value !== undefined));

  // Tìm theo khóa chính; where thêm điều kiện phạm vi (vd. { request_id }). forUpdate = khóa dòng theo kiểu `lock`,
  // bắt buộc đang trong transaction (không có thì báo lỗi lập trình thay vì âm thầm bỏ khóa). Không thấy -> null.
  async function findById(id, { where = {}, forUpdate = false } = {}) {
    if (forUpdate && !options.transaction) throw new TypeError('Transaction required for row lock');
    return Model.findOne({
      ...options, where: { ...where, [idColumn]: id }, raw: true,
      ...(attributes ? { attributes } : {}),
      ...(forUpdate ? { lock: LOCKS[lock] } : {}),
    });
  }

  return {
    findById,

    // Một trang danh sách + tổng số dòng: { rows, count }. page (từ 1) hoặc offset; còn lại (where, attributes, include,
    // order, distinct, raw, nest) truyền thẳng xuống findAndCountAll. raw -> dòng thô; không raw -> object thường
    // (get({ plain: true }), giữ đúng mảng của quan hệ hasMany). Có include hasMany thì phải truyền distinct: true để đếm đúng.
    async findPage({ page, limit, offset = (page - 1) * limit, ...query }) {
      const { rows, count } = await Model.findAndCountAll({ ...options, ...query, limit, offset });
      return { rows: query.raw ? rows : rows.map((row) => row.get({ plain: true })), count };
    },

    // Thêm 1 dòng, trả object thường (có khóa chính DB vừa sinh).
    async insert(fields) {
      assertWritable();
      const row = await Model.create(pick(fields), { ...options });
      return row.get({ plain: true });
    },

    // Sửa theo khóa chính; không có cột nào hợp lệ thì không ghi. reread = true (mặc định) đọc lại bản mới nhất,
    // false thì không tốn thêm câu SELECT (trả undefined).
    async update(id, fields, { reread = true } = {}) {
      assertWritable();
      const values = pick(fields);
      if (Object.keys(values).length) {
        if (touchUpdatedAt) values.updated_at = literal(DB_NOW_UTC);
        await Model.update(values, { ...options, where: { [idColumn]: id } });
      }
      return reread ? findById(id) : undefined;
    },
  };
}
