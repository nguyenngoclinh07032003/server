// z (Zod): kiểm tra hợp lệ params (:id) và query (page, limit).
import { z } from 'zod';
// AppError: ném lỗi 404 SERVICE_NOT_FOUND khi dịch vụ không tồn tại hoặc đang ẩn.
import { AppError } from '../../shared/utils/app-error.js';
// createServiceReviewsRepository: tầng truy vấn DB đọc thống kê và danh sách nhận xét.
import { createServiceReviewsRepository } from './service-reviews.repository.js';
// sharedParse: hàm tiện ích validate Zod và tự ném AppError 400 nếu sai định dạng.
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

// paramsSchema: kiểm tra id dịch vụ phải là số nguyên dương (1..19 chữ số).
const paramsSchema = z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/, 'Invalid ID.') });
// querySchema: kiểm tra phân trang page (1..1000, mặc định 1) và limit (1..20, mặc định 10).
const querySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(20).default(10),
}).strict();

// parse: rút gọn lời gọi sharedParse với thông điệp lỗi chung cho phân hệ này.
const parse = (schema, input) => sharedParse(schema, input ?? {}, 'Invalid parameters.', 'query');

// Che tên khách: giữ họ, các chữ sau chỉ còn chữ cái đầu ("Nguyễn Văn An" -> "Nguyễn V. A."). Không trả SĐT, email, mã đơn.
export function maskCustomerName(name) {
  // Tách họ tên thành mảng các từ, bỏ khoảng trắng thừa.
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Khách hàng';
  // Tên chỉ có 1 từ -> chỉ giữ chữ cái đầu + ***.
  if (parts.length === 1) return `${[...parts[0]][0]}***`;
  // Nhiều từ -> giữ nguyên từ đầu (họ), các từ sau viết tắt chữ cái đầu kèm dấu chấm.
  return [parts[0], ...parts.slice(1).map((p) => `${[...p][0].toUpperCase()}.`)].join(' ');
}

// num: ép giá trị số từ DB về Number (giữ null nếu không có).
const num = (v) => (v == null ? null : Number(v));

// createServiceReviewsService: tầng nghiệp vụ tổng hợp điểm đánh giá và danh sách nhận xét cho app khách.
export function createServiceReviewsService({ repository = createServiceReviewsRepository } = {}) {
  return {
    // list: nhận params (:id) và query (page, limit), kiểm tra dịch vụ đang bật, chạy song song stats + list rồi map kết quả.
    async list(params, query) {
      // Lấy id dịch vụ và bộ lọc phân trang f đã qua kiểm tra Zod.
      const { id } = parse(paramsSchema, params);
      const f = parse(querySchema, query);
      const repo = repository();
      // Dịch vụ không tồn tại hoặc đã bị ẩn -> trả 404.
      if (!(await repo.findActiveService(id))) throw new AppError(404, 'SERVICE_NOT_FOUND', 'Service not found.');
      // Chạy song song 2 câu SQL: thống kê tổng quan (stats) và danh sách trang hiện tại (rows).
      const [stats, rows] = await Promise.all([repo.stats(id), repo.list(id, f)]);
      const total = Number(stats?.count || 0);
      const five = Number(stats?.five_star || 0);
      return {
        // summary: điểm trung bình làm tròn 1 chữ số thập phân, tổng lượt đánh giá và % hài lòng (5 sao).
        summary: {
          rating_average: stats?.avg != null ? Math.round(Number(stats.avg) * 10) / 10 : null,
          rating_count: total,
          five_star_count: five,
          satisfaction_percent: total ? Math.round((five / total) * 100) : null,
        },
        // items: danh sách nhận xét đã che tên khách (maskCustomerName) và đổi thời gian sang ISO UTC.
        items: rows.map((r) => ({
          review_id: num(r.review_id),
          customer_display_name: maskCustomerName(r.customer_name),
          rating: num(r.rating),
          review_text: r.review_text ?? null,
          created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
        })),
        // pagination: thông tin phân trang cho app tải thêm (infinite scroll / paging).
        pagination: { page: f.page, limit: f.limit, total, totalPages: Math.ceil(total / f.limit) || 1 },
      };
    },
  };
}
