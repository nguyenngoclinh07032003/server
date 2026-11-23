import { z } from 'zod';
import { AppError } from '../../shared/utils/app-error.js';
import { createServiceReviewsRepository } from './service-reviews.repository.js';
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

// paramsSchema: kiểm tra id dịch vụ phải là số nguyên dương (1..19 chữ số).
const paramsSchema = z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/, 'Invalid ID.') });
// querySchema: kiểm tra phân trang page (1..1000, mặc định 1) và limit (1..20, mặc định 10).
const querySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(20).default(10),
}).strict();

// Parse Zod cho params/query; lỗi trả 400.
const parse = (schema, input) => sharedParse(schema, input ?? {}, 'Invalid parameters.', 'query');

// Che tên khách: giữ họ, các chữ sau chỉ còn chữ cái đầu ("Nguyễn Văn An" -> "Nguyễn V. A."). Không trả SĐT, email, mã đơn.
export function maskCustomerName(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Khách hàng';
  if (parts.length === 1) return `${[...parts[0]][0]}***`;
  return [parts[0], ...parts.slice(1).map((p) => `${[...p][0].toUpperCase()}.`)].join(' ');
}

// num: ép giá trị số từ DB về Number (giữ null nếu không có).
const num = (v) => (v == null ? null : Number(v));

// Đánh giá công khai của một dịch vụ (app khách).
export function createServiceReviewsService({ repository = createServiceReviewsRepository } = {}) {
  return {
    // Tổng hợp điểm + một trang nhận xét; dịch vụ không tồn tại / đã tắt trả 404.
    // satisfaction_percent = tỉ lệ đánh giá 5 sao (null khi chưa có đánh giá).
    async list(params, query) {
      const { id } = parse(paramsSchema, params);
      const f = parse(querySchema, query);
      const repo = repository();
      if (!(await repo.findActiveService(id))) throw new AppError(404, 'SERVICE_NOT_FOUND', 'Service not found.');
      const [stats, rows] = await Promise.all([repo.stats(id), repo.list(id, f)]);
      const total = Number(stats?.count || 0);
      const five = Number(stats?.five_star || 0);
      return {
        summary: {
          rating_average: stats?.avg != null ? Math.round(Number(stats.avg) * 10) / 10 : null,
          rating_count: total,
          five_star_count: five,
          satisfaction_percent: total ? Math.round((five / total) * 100) : null,
        },
        items: rows.map((r) => ({
          review_id: num(r.review_id),
          customer_display_name: maskCustomerName(r.customer_name),
          rating: num(r.rating),
          review_text: r.review_text ?? null,
          created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
        })),
        pagination: { page: f.page, limit: f.limit, total, totalPages: Math.ceil(total / f.limit) || 1 },
      };
    },
  };
}
