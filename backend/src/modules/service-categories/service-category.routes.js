import { Router } from 'express';
import { authenticate, authenticateOptional } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createServiceCategoryController } from './service-category.controller.js';

// /service-categories: xem công khai (người có category.read hoặc category.manage thấy cả danh mục đã ẩn); tạo/sửa/bật tắt cần category.manage.
export function createServiceCategoryRoutes(service, sessionService) {
  const router = Router();
  const controller = createServiceCategoryController(service);
  const viewer = authenticateOptional(sessionService);
  const manage = [authenticate(sessionService), requirePermission(PERMISSIONS.CATEGORY_MANAGE)];

  // Xem: đăng nhập không bắt buộc (để biết người xem có được thấy danh mục ẩn không).
  router.get('/', viewer, controller.list);
  router.get('/:id', viewer, controller.detail);
  // Ghi: bắt buộc đăng nhập + category.manage.
  router.post('/', ...manage, controller.create);
  router.patch('/:id', ...manage, controller.update);
  router.patch('/:id/status', ...manage, controller.updateStatus);

  return router;
}
