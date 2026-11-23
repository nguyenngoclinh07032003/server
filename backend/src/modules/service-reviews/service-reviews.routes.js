// Router: tạo nhóm tuyến Express cho đánh giá theo dịch vụ.
import { Router } from 'express';
// asyncHandler: bắt lỗi promise để chuyển về errorHandler.
import { asyncHandler } from '../../shared/utils/async-handler.js';
// success: chuẩn hóa JSON trả về.
import { success } from '../../shared/utils/response.js';
// createServiceReviewsService: service tính điểm trung bình và che tên khách hàng.
import { createServiceReviewsService } from './service-reviews.service.js';

/**
 * GET /customer/services/:id/reviews?page=&limit= : điểm trung bình + nhận xét của khách cho một dịch vụ.
 * Công khai như /customer/services/:id (khách xem trước khi đặt); tên khách đã che.
 */
// createServiceReviewsRoutes: gắn tuyến /:id/reviews dưới nhánh /customer/services.
export function createServiceReviewsRoutes(service = createServiceReviewsService()) {
  const router = Router();
  // Nhận req.params (:id dịch vụ) và req.query (page, limit), cache 60 giây rồi trả kết quả từ service.list().
  router.get('/:id/reviews', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    success(res, { code: 'SERVICE_REVIEWS_RETRIEVED', message: 'Service reviews retrieved.', data: await service.list(req.params, req.query) });
  }));
  return router;
}
