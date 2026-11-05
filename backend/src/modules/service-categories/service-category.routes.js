import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireRole } from '../../shared/middlewares/authorize.js';
import { createServiceCategoryController } from './service-category.controller.js';

// Quản trị danh mục dịch vụ: chỉ ADMIN đã đăng nhập.
export function createServiceCategoryRoutes(service, sessionService) {
  const router = Router();
  const controller = createServiceCategoryController(service);
  router.use(authenticate(sessionService));
  router.use(requireRole('ADMIN'));

  router.get('/', controller.list);
  router.get('/:id', controller.detail);
  router.post('/', controller.create);
  router.patch('/:id', controller.update);
  router.patch('/:id/status', controller.updateStatus);

  return router;
}
