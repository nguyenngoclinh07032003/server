// Nhận biết lỗi ràng buộc của PostgreSQL (qua Sequelize hoặc pg) để service đổi sang mã lỗi nghiệp vụ riêng.
// Dùng chung với error-handler.js: lỗi không được service bắt thì error-handler trả 409 chung.

/** SQLSTATE PostgreSQL của lỗi Sequelize/pg, nếu lấy được. */
// sqlState: lấy mã lỗi 5 ký tự của PostgreSQL (vd. 23505 = trùng dữ liệu) từ error.parent / error.original / error.code.
// Regex /^[0-9A-Z]{5}$/ (mẫu kiểm tra chuỗi) đảm bảo error.code đúng dạng mã SQLSTATE; không khớp thì undefined.
export const sqlState = (error) =>
  error?.parent?.code ?? error?.original?.code ?? (/^[0-9A-Z]{5}$/.test(error?.code ?? '') ? error.code : undefined);

// Trùng UNIQUE (23505).
export const isUniqueViolation = (error) => error?.name === 'SequelizeUniqueConstraintError' || sqlState(error) === '23505';

// Vướng khóa ngoại (23503): dữ liệu tham chiếu không tồn tại, hoặc dòng còn được bảng khác tham chiếu.
export const isForeignKeyViolation = (error) => error?.name === 'SequelizeForeignKeyConstraintError' || sqlState(error) === '23503';

// Chạy work; lỗi trùng UNIQUE (23505) thì ném toError(error) (thường là AppError 409 có mã riêng), lỗi khác giữ nguyên.
// Thay cho khối try { ... } catch (e) { if (isUniqueViolation(e)) throw ...; throw e; } lặp ở các service.
export async function onUniqueViolation(work, toError) {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error)) throw toError(error);
    throw error;
  }
}
