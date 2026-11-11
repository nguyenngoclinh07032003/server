import { z } from 'zod';
import { AppError } from '../../shared/utils/app-error.js';
import { createServiceReviewsRepository } from './service-reviews.repository.js';

const paramsSchema = z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/, 'Invalid ID.') });
const querySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(20).default(10),
}).strict();

function parse(schema, input) {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid parameters.',
      parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'query', message: i.message })));
  }
  return parsed.data;
}

// Che tên khách: giữ họ, các chữ sau chỉ còn chữ cái đầu ("Nguyễn Văn An" -> "Nguyễn V. A."). Không trả SĐT, email, mã đơn.
export function maskCustomerName(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Khách hàng';
  if (parts.length === 1) return `${[...parts[0]][0]}***`;
  return [parts[0], ...parts.slice(1).map((p) => `${[...p][0].toUpperCase()}.`)].join(' ');
}

const num = (v) => (v == null ? null : Number(v));

export function createServiceReviewsService({ repository = createServiceReviewsRepository } = {}) {
  return {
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
