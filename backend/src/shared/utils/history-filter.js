// zod: thư viện kiểm tra dữ liệu đầu vào (đúng kiểu, đúng định dạng) từ app gửi lên.
import { z } from 'zod';
// Op: các toán tử so sánh của Sequelize (lớn hơn, nhỏ hơn...) để dựng điều kiện truy vấn.
import { Op } from 'sequelize';

// Bộ lọc dùng chung cho danh sách lịch sử đơn (khách / thợ): tìm theo mã đơn và khoảng ngày.
// Ngày nhận dạng YYYY-MM-DD theo giờ Việt Nam (+07:00), tính trọn ngày: from 00:00 -> hết ngày to.
// day: luật kiểm tra một chuỗi ngày hợp lệ dạng YYYY-MM-DD; sai thì báo câu lỗi bên trong.
const day = z.string().date('Date must be in YYYY-MM-DD format.');

// Các trường lọc để module khác gộp vào schema của mình (vd. schema danh sách đơn).
export const historyFilterFields = {
  // search: từ khóa tìm, tự cắt khoảng trắng 2 đầu, tối đa 50 ký tự, không bắt buộc.
  search: z.string().trim().max(50, 'Search must be at most 50 characters.').optional(),
  // from: ngày bắt đầu (không bắt buộc).
  from: day.optional(),
  // to: ngày kết thúc (không bắt buộc).
  to: day.optional(),
};

// Dùng trong .superRefine của schema có historyFilterFields.
// Kiểm tra thêm: ngày "from" không được sau ngày "to".
export function checkDateRange(data, ctx) {
  // Có đủ hai ngày và from > to (so chuỗi YYYY-MM-DD đúng thứ tự thời gian) -> lỗi.
  if (data.from && data.to && data.from > data.to) {
    // Thêm lỗi vào trường "to" để app biết ô nào sai.
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: '"to" must be on or after "from".' });
  }
}

// VN_OFFSET: múi giờ Việt Nam, ghép vào chuỗi ngày để lấy đúng 00:00 giờ VN.
const VN_OFFSET = '+07:00';
// DAY_MS: số mili giây trong một ngày (24 giờ).
const DAY_MS = 24 * 60 * 60 * 1000;

// Điều kiện Sequelize cho cột thời gian theo from/to; không có cả hai -> null.
export function dateRangeWhere({ from, to }) {
  // Không lọc theo ngày -> null (nơi gọi bỏ qua điều kiện này).
  if (!from && !to) return null;
  // range: object điều kiện, vd. { [Op.gte]: ..., [Op.lt]: ... }.
  const range = {};
  // Có from -> thời gian >= 00:00 giờ VN của ngày from.
  if (from) range[Op.gte] = new Date(`${from}T00:00:00${VN_OFFSET}`);
  // Có to -> thời gian < 00:00 của ngày SAU ngày to (để lấy trọn ngày to).
  if (to) range[Op.lt] = new Date(new Date(`${to}T00:00:00${VN_OFFSET}`).getTime() + DAY_MS);
  // Trả điều kiện để gắn vào where của truy vấn.
  return range;
}
