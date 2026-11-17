import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission, requireAnyPermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createAdminAccountController } from './admin-account.controller.js';

// Chặn theo mã quyền; phạm vi MANAGER (chỉ role thấp hơn) vẫn do service kiểm tra trong transaction.
export function createAdminAccountRoutes(service, sessionService) {
  const router = Router();
  const controller = createAdminAccountController(service, sessionService);
  router.use(authenticate(sessionService));
  // account.read: mọi tài khoản; chỉ có customer.read: controller giới hạn về tài khoản CUSTOMER.
  const canRead = requireAnyPermission(PERMISSIONS.ACCOUNT_READ, PERMISSIONS.CUSTOMER_READ);

  router.get('/', canRead, controller.list);
  router.get('/:id', canRead, controller.detail);
  // Tạo tài khoản nhân sự: dùng POST /users (trang Nhân sự). Ở đây chỉ còn tạo tài khoản khách hàng.
  // Tạo tài khoản KHÁCH HÀNG hộ khách (ADMIN, MANAGER, OFFICE_STAFF mặc định); service kiểm tra lại quyền.
  router.post('/customers', requirePermission(PERMISSIONS.CUSTOMER_CREATE), controller.createCustomer);
  // MANAGER chỉ đặt LOCKED/INACTIVE cho role thấp hơn; service kiểm tra lại trong transaction.
  router.patch('/:id/status', requirePermission(PERMISSIONS.USER_UPDATE), controller.updateStatus);
  router.delete('/:id', requirePermission(PERMISSIONS.ACCOUNT_DELETE), controller.remove);

  return router;
}
