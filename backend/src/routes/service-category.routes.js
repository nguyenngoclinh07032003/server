import { Router } from 'express';
import { createServiceCategoryController } from '../controllers/service-category.controller.js';
import { createServiceCategoryService } from '../services/service-category.service.js';
import { authenticate } from '../middlewares/authenticate.js';
import { requireRole } from '../middlewares/authorize.js';

export function createServiceCategoryRoutes(
  service = createServiceCategoryService(),
  sessionService,
) {
  const router = Router();
  const controller = createServiceCategoryController(service);

  // Yêu cầu xác thực đăng nhập và quyền Quản trị viên (ADMIN)
  if (sessionService) {
    router.use(authenticate(sessionService));
  }
  router.use(requireRole('ADMIN'));

  // GET /api/v1/admin/service-categories - Danh sách danh mục
  router.get('/', controller.list);

  // GET /api/v1/admin/service-categories/:id - Chi tiết danh mục
  router.get('/:id', controller.detail);

  // POST /api/v1/admin/service-categories - Tạo mới danh mục
  router.post('/', controller.create);

  // PATCH /api/v1/admin/service-categories/:id - Cập nhật thông tin danh mục
  router.patch('/:id', controller.update);

  // PATCH /api/v1/admin/service-categories/:id/status - Bật/tắt trạng thái
  router.patch('/:id/status', controller.updateStatus);

  return router;
}

