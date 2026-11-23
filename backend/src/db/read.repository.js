// ormContext: lấy model, kết nối và transaction hiện tại (xem orm-context.js).
import { ormContext } from './orm-context.js';

// Chỉ đọc model đã đăng ký; không nhận tên bảng/cột tùy ý từ request.
// Repository "chỉ đọc" dùng chung: tìm theo khóa chính và lấy danh sách có phân trang. Hiện chỉ test dùng.
// table = tên model, primaryKey = mảng cột khóa chính, columns = mọi cột, generatedColumns = cột DB tự sinh,
// hiddenColumns = cột không bao giờ trả ra (vd. password_hash). context = transaction hoặc bộ ORM có sẵn.
export default function createReadRepository({ table, primaryKey, columns,
  generatedColumns = [], hiddenColumns = [] }, context) {
  // Nếu context đã là bộ { models, options } thì dùng luôn; không thì dựng từ ormContext.
  const { models, options } = context?.models ? context : ormContext(context);
  // model: model Sequelize của bảng cần đọc.
  const model = models[table];
  // Kiểm tra cấu hình: phải có model, có khóa chính, và mọi cột khóa/tự sinh/ẩn đều nằm trong columns; sai -> báo lỗi ngay lúc tạo.
  if (!model || !primaryKey.length || [...primaryKey, ...generatedColumns, ...hiddenColumns]
    .some(column => !columns.includes(column))) throw new TypeError('Invalid model configuration');
  // visible: các cột được phép trả ra = mọi cột trừ cột ẩn (Zero-Leakage: không lộ dữ liệu nhạy cảm).
  const visible = columns.filter(column => !hiddenColumns.includes(column));
  // Không còn cột nào để trả -> cấu hình vô nghĩa, báo lỗi.
  if (!visible.length) throw new TypeError('Model needs visible columns');
  // Giữ bộ lọc là giá trị đơn; chặn cột ẩn và object chứa toán tử do client tự gửi.
  function filter(where) {
    // Duyệt từng cặp cột = giá trị trong bộ lọc.
    for (const [column, value] of Object.entries(where)) {
      // Cột lạ / cột ẩn, giá trị undefined, hoặc giá trị là object (vd. { $gt: ... }) -> chặn để tránh dò dữ liệu.
      if (!visible.includes(column) || value === undefined || (value !== null && typeof value === 'object')) {
        // Báo lỗi lập trình (TypeError) thay vì chạy truy vấn nguy hiểm.
        throw new TypeError('Unknown, hidden or invalid filter column');
      }
    }
    // Bộ lọc sạch thì trả nguyên để đưa vào where.
    return where;
  }
  // Trả về object đã khóa (freeze) gồm thông tin cấu hình và 2 hàm đọc.
  return Object.freeze({ table, primaryKey, columns, generatedColumns, hiddenColumns,
    // findById: tìm một dòng theo khóa chính.
    async findById(id) {
      // key: khóa đơn thì tự gói thành { tên_cột: id }; khóa ghép thì id phải là object chứa đủ các cột khóa.
      const key = primaryKey.length === 1 ? { [primaryKey[0]]: id } : id;
      // Khóa thiếu cột, thừa cột hoặc có giá trị rỗng -> báo lỗi (không cho tìm mơ hồ).
      if (!key || typeof key !== 'object' || Object.keys(key).length !== primaryKey.length
        || primaryKey.some(column => key[column] === undefined || key[column] === null)) {
        // Bắt buộc truyền đủ khóa chính.
        throw new TypeError('Complete primary key required');
      }
      // Lấy 1 dòng, chỉ các cột visible; raw: true = trả object thường thay vì instance Sequelize.
      return model.findOne({ ...options, attributes: visible, where: filter(key), raw: true });
    },
    // findAll: lấy danh sách có lọc và phân trang (mặc định 20 dòng, bỏ qua 0 dòng).
    async findAll({ where = {}, limit = 20, offset = 0 } = {}) {
      // limit phải là số nguyên 1..100 và offset >= 0; sai -> báo lỗi (chặn lấy cả bảng một lần).
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100
        || !Number.isSafeInteger(offset) || offset < 0) throw new RangeError('Invalid pagination');
      // Truy vấn theo bộ lọc đã kiểm tra, sắp tăng dần theo khóa chính để phân trang ổn định.
      return model.findAll({ ...options, attributes: visible, where: filter(where),
        order: primaryKey.map(column => [column, 'ASC']), limit, offset, raw: true });
    },
  });
}
