import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireRole } from '../../shared/middlewares/authorize.js';
import { createAdminAccountController } from './admin-account.controller.js';

// Chặn người chưa đăng nhập hoặc không phải ADMIN trước khi xử lý quản trị tài khoản.
export function createAdminAccountRoutes(service, sessionService) {
  const router = Router();
  const controller = createAdminAccountController(service, sessionService);
  router.use(authenticate(sessionService));


  // Kiểm tra vai trò ADMIN trước khi cho phép truy cập các API quản trị tài khoản.
  router.use(requireRole('ADMIN'));

  router.get('/', controller.list);
  router.get('/:id', controller.detail);
  router.post('/', controller.create);
  router.patch(
    '/:id/status',
    controller.updateStatus,
  );

  return router;
}
