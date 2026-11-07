import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
import { createServiceCatalogController } from './service-catalog.controller.js';

// Quản trị dịch vụ: ADMIN và MANAGER đã đăng nhập, cùng toàn quyền xem/tạo/sửa/bật tắt.
export function createServiceCatalogRoutes(service, sessionService) {
  const router = Router();
  const controller = createServiceCatalogController(service);
  router.use(authenticate(sessionService));
  router.use(requireAnyRole('ADMIN', 'MANAGER'));

  router.get('/', controller.list);
  router.get('/:id', controller.detail);
  router.post('/', controller.create);
  router.patch('/:id', controller.update);
  router.patch('/:id/status', controller.updateStatus);

  return router;
}
