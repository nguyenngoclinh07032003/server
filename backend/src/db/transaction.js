import { sequelize } from '../config/sequelize.js';

// Tự COMMIT khi thành công, ROLLBACK khi lỗi; service truyền transaction xuống repository.
export function withTransaction(work) {
  return sequelize.transaction(work);
}
