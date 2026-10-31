import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { requireRole } from '../middlewares/authorize.js';
import { createAdminAccountController } from '../controllers/admin-account.controller.js';

// Chặn người chưa đăng nhập hoặc không phải ADMIN trước khi xử lý quản trị tài khoản.
export function createAdminAccountRoutes(service, sessionService) {
  const router = Router();
  const controller = createAdminAccountController(service, sessionService);
  router.use(authenticate(sessionService));

  // Kiểm tra vai trò ADMIN trước khi cho phép truy cập các API quản trị tài khoản.
  router.use(requireRole('ADMIN'));

  router.get('/', controller.list);
  router.get('/roles', controller.roles);
  router.get('/:id', controller.detail);
  router.post('/', controller.create);
  router.patch(
    '/:id/status',
    controller.updateStatus,
  );

  return router;
}
