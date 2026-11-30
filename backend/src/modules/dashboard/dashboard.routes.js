import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /dashboard — trang chủ web. Chỉ cần đăng nhập; từng khối được lọc theo quyền trong service.
export function createDashboardRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // Các khối dashboard theo quyền của người đang đăng nhập.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'DASHBOARD_RETRIEVED', message: 'Đã lấy dữ liệu tổng quan.', data: await service.forViewer(req.auth.permissions) })));
  return router;
}
