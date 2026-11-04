import { ormContext } from './orm-context.js';

// Chỉ đọc model đã đăng ký; không nhận tên bảng/cột tùy ý từ request.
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
    async findById(id) {
      const key = primaryKey.length === 1 ? { [primaryKey[0]]: id } : id;
      if (!key || typeof key !== 'object' || Object.keys(key).length !== primaryKey.length
        || primaryKey.some(column => key[column] === undefined || key[column] === null)) {
        throw new TypeError('Complete primary key required');
      }
      return model.findOne({ ...options, attributes: visible, where: filter(key), raw: true });
    },
    async findAll({ where = {}, limit = 20, offset = 0 } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100
        || !Number.isSafeInteger(offset) || offset < 0) throw new RangeError('Invalid pagination');
      return model.findAll({ ...options, attributes: visible, where: filter(where),
        order: primaryKey.map(column => [column, 'ASC']), limit, offset, raw: true });
    },
  });
}
