import { z } from 'zod';
import { Op } from 'sequelize';

// Bộ lọc dùng chung cho danh sách lịch sử đơn (khách / thợ): tìm theo mã đơn và khoảng ngày.
// Ngày nhận dạng YYYY-MM-DD theo giờ Việt Nam (+07:00), tính trọn ngày: from 00:00 -> hết ngày to.
const day = z.string().date('Date must be in YYYY-MM-DD format.');

export const historyFilterFields = {
  search: z.string().trim().max(50, 'Search must be at most 50 characters.').optional(),
  from: day.optional(),
  to: day.optional(),
};

// Dùng trong .superRefine của schema có historyFilterFields.
export function checkDateRange(data, ctx) {
  if (data.from && data.to && data.from > data.to) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: '"to" must be on or after "from".' });
  }
}

const VN_OFFSET = '+07:00';
const DAY_MS = 24 * 60 * 60 * 1000;

// Điều kiện Sequelize cho cột thời gian theo from/to; không có cả hai -> null.
export function dateRangeWhere({ from, to }) {
  if (!from && !to) return null;
  const range = {};
  if (from) range[Op.gte] = new Date(`${from}T00:00:00${VN_OFFSET}`);
  if (to) range[Op.lt] = new Date(new Date(`${to}T00:00:00${VN_OFFSET}`).getTime() + DAY_MS);
  return range;
}

// ILIKE an toàn: thoát ký tự đại diện % _ \ do người dùng gõ.
export const containsLike = (text) => ({ [Op.iLike]: `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%` });
