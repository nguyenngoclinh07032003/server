// Transaction: lớp transaction của Sequelize, dùng để nhận biết tham số truyền vào có phải transaction không.
import { Transaction } from 'sequelize';
// sequelize: kết nối mặc định tới PostgreSQL khi không có transaction nào được truyền vào.
import { sequelize } from '../config/sequelize.js';
// getModels: lấy bộ model (bảng hrmss.*) đã khai báo cho một kết nối.
import { getModels } from './sequelize.models.js';

// Truyền đúng transaction vào ORM; context test có thể mở/đóng transaction sau khi tạo repository.
// Mọi repository gọi hàm này đầu tiên để biết: dùng kết nối nào, model nào, và có đang trong transaction không.
// context có thể là: một Transaction, một object { sequelize, transaction } (test), hoặc không có gì (đọc thường).
export function ormContext(context) {
  // database: nếu context là Transaction thì lấy kết nối của chính transaction đó; không thì lấy context.sequelize; cuối cùng là kết nối mặc định.
  const database = context instanceof Transaction ? context.sequelize : context?.sequelize ?? sequelize;
  // options: gắn vào mọi lệnh truy vấn để chạy trong đúng transaction.
  // Dùng getter (get transaction) để đọc transaction lúc truy vấn chạy, không chốt cứng lúc tạo repository.
  const options = { get transaction() { return context instanceof Transaction ? context : context?.transaction; } };
  // Trả về bộ model, kết nối và options để repository dùng.
  return { models: getModels(database), database, options };
}
