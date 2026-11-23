import { Transaction } from 'sequelize';
import { sequelize } from '../config/sequelize.js';
import { getModels } from './sequelize.models.js';

// Truyền đúng transaction vào ORM; context test có thể mở/đóng transaction sau khi tạo repository.
// Mọi repository gọi hàm này đầu tiên để biết: dùng kết nối nào, model nào, và có đang trong transaction không.
// context có thể là: một Transaction, một object { sequelize, transaction } (test), hoặc không có gì (đọc thường).
export function ormContext(context) {
  const database = context instanceof Transaction ? context.sequelize : context?.sequelize ?? sequelize;
  const options = { get transaction() { return context instanceof Transaction ? context : context?.transaction; } };
  return { models: getModels(database), database, options };
}
