import { Router } from 'express';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { createServiceReviewsService } from './service-reviews.service.js';

/**
 * GET /customer/services/:id/reviews?page=&limit= : điểm trung bình + nhận xét của khách cho một dịch vụ.
 * Công khai như /customer/services/:id (khách xem trước khi đặt); tên khách đã che.
 */
// createServiceReviewsRoutes: gắn tuyến /:id/reviews dưới nhánh /customer/services.
export function createServiceReviewsRoutes(service = createServiceReviewsService()) {
  const router = Router();
  // Cho phép cache công khai 60 giây (dữ liệu không riêng tư).
  router.get('/:id/reviews', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    success(res, { code: 'SERVICE_REVIEWS_RETRIEVED', message: 'Service reviews retrieved.', data: await service.list(req.params, req.query) });
  }));
  return router;
}
