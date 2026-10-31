import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { AppError } from '../utils/app-error.js';
import { createCustomerController } from '../controllers/customer.controller.js';
// Tuyến API dành riêng cho khách hàng (Customer)
export function createCustomerRoutes(customerService, sessionService) {
  const router = Router();
  const controller = createCustomerController(customerService);

  // Mọi API trong /customer đều bắt buộc đăng nhập
  router.use(authenticate(sessionService));

  // Kiểm tra vai trò CUSTOMER hoặc ADMIN (chặn TECHNICIAN, OFFICE_STAFF thao tác nhầm)
  router.use((req, _res, next) => {
    const role = req.auth.account.role.role_code;
    if (role === 'CUSTOMER' || role === 'ADMIN') return next();
    return next(new AppError(403, 'FORBIDDEN', 'Chỉ khách hàng mới có quyền truy cập khu vực này.'));
  });

  router.get('/profile', controller.getProfile);

  router.get('/addresses', controller.listAddresses);
  router.post(
    '/addresses',
    controller.addAddress
  );
  router.patch(
    '/addresses/:id',
    controller.updateAddress
  );
  router.delete(
    '/addresses/:id',
    controller.deleteAddress
  );

  return router;
}

