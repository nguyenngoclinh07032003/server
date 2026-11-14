import { Op } from 'sequelize';

// Mẫu ILIKE "chứa chuỗi": thoát ký tự đại diện % _ \ do người dùng gõ để chúng được hiểu là chữ thường.
export const likePattern = (text) => `%${String(text).replace(/[\\%_]/g, '\\$&')}%`;

// Điều kiện Sequelize: cột chứa chuỗi, không phân biệt hoa thường.
export const containsLike = (text) => ({ [Op.iLike]: likePattern(text) });
