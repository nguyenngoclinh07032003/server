import { ormContext } from './orm-context.js';

// Chỉ đọc model đã đăng ký; không nhận tên bảng/cột tùy ý từ request.
// Repository "chỉ đọc" dùng chung: tìm theo khóa chính và lấy danh sách có phân trang. Hiện chỉ test dùng.
// table = tên model, primaryKey = mảng cột khóa chính, columns = mọi cột, generatedColumns = cột DB tự sinh,
// hiddenColumns = cột không bao giờ trả ra (vd. password_hash). context = transaction hoặc bộ ORM có sẵn.
export default function createReadRepository({ table, primaryKey, columns,
  generatedColumns = [], hiddenColumns = [] }, context) {
  const { models, options } = context?.models ? context : ormContext(context);
  const model = models[table];
  if (!model || !primaryKey.length || [...primaryKey, ...generatedColumns, ...hiddenColumns]
    .some(column => !columns.includes(column))) throw new TypeError('Invalid model configuration');
  const visible = columns.filter(column => !hiddenColumns.includes(column));
  if (!visible.length) throw new TypeError('Model needs visible columns');
  // Giữ bộ lọc là giá trị đơn; chặn cột ẩn và object chứa toán tử do client tự gửi.
  function filter(where) {
    for (const [column, value] of Object.entries(where)) {
      if (!visible.includes(column) || value === undefined || (value !== null && typeof value === 'object')) {
        throw new TypeError('Unknown, hidden or invalid filter column');
      }
    }
    return where;
  }
  return Object.freeze({ table, primaryKey, columns, generatedColumns, hiddenColumns,
    // Tìm 1 dòng theo khóa chính (khóa kép thì truyền object đủ mọi cột khóa); không thấy -> null.
    async findById(id) {
      const key = primaryKey.length === 1 ? { [primaryKey[0]]: id } : id;
      if (!key || typeof key !== 'object' || Object.keys(key).length !== primaryKey.length
        || primaryKey.some(column => key[column] === undefined || key[column] === null)) {
        throw new TypeError('Complete primary key required');
      }
      return model.findOne({ ...options, attributes: visible, where: filter(key), raw: true });
    },
    // Danh sách theo bộ lọc bằng, sắp theo khóa chính; limit 1–100, sai thì ném RangeError.
    async findAll({ where = {}, limit = 20, offset = 0 } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100
        || !Number.isSafeInteger(offset) || offset < 0) throw new RangeError('Invalid pagination');
      return model.findAll({ ...options, attributes: visible, where: filter(where),
        order: primaryKey.map(column => [column, 'ASC']), limit, offset, raw: true });
    },
  });
}
