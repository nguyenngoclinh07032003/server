import { z } from 'zod';
import { withTransaction } from '../db/transaction.js';
import { AppError } from './utils/app-error.js';
import { idParam, parseOrThrow, parseQuery } from './utils/validation.js';
import { onUniqueViolation } from './utils/db-errors.js';

// Phần dùng chung của tầng service: đọc id trên URL, đọc query, chạy transaction với repository, báo 404, đổi lỗi trùng thành 409.
// Nhận đúng transaction / repository như service (test truyền repo giả vẫn chạy).
// Không gói log.operation: meta mỗi nơi khác nhau và phải ghi SAU commit, để service tự gọi cho rõ.
export function createBaseService({ transaction = withTransaction, repository }) {
  return {
    // Đọc tham số query theo schema (400 'Invalid parameters.' nếu sai). Hàm gốc: shared/utils/validation.js parseQuery.
    parseQuery,

    // Chạy work; lỗi trùng UNIQUE (23505) -> ném toError(error), lỗi khác giữ nguyên. Hàm gốc: shared/utils/db-errors.js.
    onUnique: onUniqueViolation,

    // Đọc các id trên URL ({ id: rawId, recordId: rawRecordId }) -> chuỗi số; sai thì 400 VALIDATION_ERROR với message.
    parseIds(values, message) {
      const schema = z.object(Object.fromEntries(Object.keys(values).map((key) => [key, idParam])));
      const input = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value ?? '')]));
      return parseOrThrow(schema, input, message, 'id');
    },

    // Chạy work(repo, client) trong 1 transaction; repo tạo từ client của transaction đó.
    inTransaction(work) {
      return transaction((client) => work(repository(client), client));
    },

    // Repository ngoài transaction (chỉ đọc).
    repository: () => repository(),

    // row rỗng -> 404 với mã lỗi riêng; có thì trả lại row.
    orNotFound(row, code, message) {
      if (!row) throw new AppError(404, code, message);
      return row;
    },
  };
}
