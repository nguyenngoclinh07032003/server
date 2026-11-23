import { sequelize } from '../config/sequelize.js';

// Tự COMMIT khi thành công, ROLLBACK khi lỗi; service truyền transaction xuống repository.
// Ý nghĩa: "làm hết hoặc không làm gì" — vd. hủy đơn + trả voucher + ghi lịch sử phải cùng thành công,
// lỗi giữa chừng thì DB quay về như trước, không để đơn ở trạng thái nửa vời.
// work: hàm async nhận transaction (thường đặt tên client) để truyền xuống các repository.
export function withTransaction(work) {
  return sequelize.transaction(work);
}
