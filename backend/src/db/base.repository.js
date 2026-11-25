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
//  - activeColumn: cột cờ active (vd. 'is_active') cho softDelete / restore.
export function createBaseRepository(context, {
  model, idColumn, writable, attributes, lock = 'UPDATE', touchUpdatedAt = false, activeColumn,
}) {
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

  // Bật / tắt cờ active (xóa mềm / khôi phục).
  async function setActive(id, active) {
    assertWritable();
    if (!activeColumn) throw new TypeError(`Base repository for ${model} has no activeColumn`);
    const [changed] = await Model.update(
      { [activeColumn]: active, ...(touchUpdatedAt ? { updated_at: literal(DB_NOW_UTC) } : {}) },
      { ...options, where: { [idColumn]: id } },
    );
    return changed;
  }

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

  const api = {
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

    // Thêm nhiều dòng một lần (bulkCreate); mỗi dòng chỉ giữ cột writable. Mảng rỗng thì không ghi. Trả số dòng đã thêm.
    async insertMany(rows) {
      assertWritable();
      if (!rows.length) return 0;
      await Model.bulkCreate(rows.map(pick), { ...options });
      return rows.length;
    },

    // Sửa mọi dòng khớp where; chỉ ghi cột writable (có touchUpdatedAt thì ghi luôn updated_at).
    // where rỗng bị chặn (tránh lỡ tay sửa cả bảng); không có cột hợp lệ thì không ghi. Trả số dòng đã sửa.
    async updateWhere(where, fields) {
      assertWritable();
      if (!where || !Reflect.ownKeys(where).length) throw new TypeError(`updateWhere on ${model} requires a non-empty where`);
      const values = pick(fields);
      if (!Object.keys(values).length) return 0;
      if (touchUpdatedAt) values.updated_at = literal(DB_NOW_UTC);
      const [changed] = await Model.update(values, { ...options, where });
      return changed;
    },

    // Đếm số dòng khớp where; query thêm include / distinct nếu cần join. Trả Number.
    async count(where = {}, query = {}) {
      return Number(await Model.count({ ...options, ...query, where }));
    },

    // Có ít nhất một dòng khớp where không (true / false).
    async exists(where = {}, query = {}) {
      return (await api.count(where, query)) > 0;
    },

    // Xóa cứng theo khóa chính (where thêm điều kiện phạm vi, vd. { recipient_id } chống IDOR). Trả số dòng đã xóa.
    async deleteById(id, { where = {} } = {}) {
      assertWritable();
      return Model.destroy({ ...options, where: { ...where, [idColumn]: id } });
    },

    // Xóa cứng mọi dòng khớp where. where rỗng bị chặn (tránh lỡ tay xóa cả bảng). Trả số dòng đã xóa.
    async deleteWhere(where) {
      assertWritable();
      if (!where || !Reflect.ownKeys(where).length) throw new TypeError(`deleteWhere on ${model} requires a non-empty where`);
      return Model.destroy({ ...options, where });
    },

    // Xóa mềm / khôi phục: dự án không có cột deleted_at, "xóa mềm" = tắt cờ activeColumn (vd. is_active).
    // Cần khai activeColumn; có touchUpdatedAt thì ghi luôn updated_at. Trả số dòng đã đổi.
    async softDelete(id) {
      return setActive(id, false);
    },
    async restore(id) {
      return setActive(id, true);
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
  return api;
}
