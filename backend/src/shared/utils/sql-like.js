// Op: các toán tử của Sequelize; ở đây dùng Op.iLike (tìm "chứa chuỗi" không phân biệt hoa thường của PostgreSQL).
import { Op } from 'sequelize';

// Mẫu ILIKE "chứa chuỗi": thoát ký tự đại diện % _ \ do người dùng gõ để chúng được hiểu là chữ thường.
// Kết quả dạng "%từ khóa%": % ở 2 đầu nghĩa là từ khóa nằm ở đâu trong cột cũng khớp.
export const likePattern = (text) => `%${String(text).replace(/[\\%_]/g, '\\$&')}%`;

// Điều kiện Sequelize: cột chứa chuỗi, không phân biệt hoa thường.
// Giá trị vẫn được truyền dạng tham số (Sequelize tự xử lý), không nối chuỗi SQL nên không bị SQL Injection.
export const containsLike = (text) => ({ [Op.iLike]: likePattern(text) });
