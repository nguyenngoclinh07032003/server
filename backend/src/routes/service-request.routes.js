import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { AppError } from '../utils/app-error.js';
import { createServiceRequestController } from '../controllers/service-request.controller.js';
export function createServiceRequestRoutes(service, sessionService) {
  const router = Router();
  const controller = createServiceRequestController(service);

  // #1 Danh mục dịch vụ công khai (Guest hoặc Customer đều xem được)
  router.get('/services', controller.listServices);

  // Middleware kiểm tra quyền CUSTOMER hoặc ADMIN
  const customerOnly = (req, _res, next) => {
    const role = req.auth?.account?.role?.role_code;
    if (role === 'CUSTOMER' || role === 'ADMIN') return next();
    return next(new AppError(403, 'FORBIDDEN', 'Chỉ khách hàng mới có quyền truy cập chức năng này.'));
  };

  // #23 Customer Dashboard
  router.get(
    '/dashboard',
    authenticate(sessionService),
    customerOnly,
    controller.getDashboard
  );

  // #24 Tuyến yêu cầu sửa chữa bắt buộc đăng nhập (Customer)
  router.post(
    '/requests',
    authenticate(sessionService),
    customerOnly,
    controller.createRequest
  );
  router.get(
    '/requests',
    authenticate(sessionService),
    customerOnly,
    controller.listMyRequests
  );
  router.get(
    '/requests/:id',
    authenticate(sessionService),
    customerOnly,
    controller.getMyRequestDetail
  );
  router.post(
    '/requests/:id/cancel',
    authenticate(sessionService),
    customerOnly,
    controller.cancelMyRequest
  );

  // #25 Xem & Phê duyệt / Từ chối báo giá (Quotation Review & Decision)
  router.get(
    '/quotations',
    authenticate(sessionService),
    customerOnly,
    controller.listMyQuotations
  );
  router.post(
    '/quotations/:id/decision',
    authenticate(sessionService),
    customerOnly,
    controller.decideQuotation
  );

  // #26 Lịch sử sửa chữa (Service History)
  router.get(
    '/history',
    authenticate(sessionService),
    customerOnly,
    controller.listMyServiceHistory
  );

  return router;
}
