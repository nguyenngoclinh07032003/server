import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireRole, requireAnyRole } from '../../shared/middlewares/authorize.js';
import { createAdminAccountController } from './admin-account.controller.js';

// Chặn người chưa đăng nhập; quản trị tài khoản là ADMIN, riêng tạo và xóa mềm (role thấp hơn) mở cho MANAGER.
export function createAdminAccountRoutes(service, sessionService) {
  const router = Router();
  const controller = createAdminAccountController(service, sessionService);
  router.use(authenticate(sessionService));
  const adminOnly = requireRole('ADMIN');

  router.get('/', adminOnly, controller.list);
  router.get('/:id', adminOnly, controller.detail);
  // MANAGER chỉ tạo role thấp hơn; service kiểm tra role yêu cầu trong transaction.
  router.post('/', requireAnyRole('ADMIN', 'MANAGER'), controller.create);
  // MANAGER chỉ đặt LOCKED/INACTIVE cho role thấp hơn; service kiểm tra lại trong transaction.
  router.patch('/:id/status', requireAnyRole('ADMIN', 'MANAGER'), controller.updateStatus);
  // Xóa cứng chỉ ADMIN.
  router.delete('/:id', adminOnly, controller.remove);

  return router;
}
