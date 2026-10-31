import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { validate } from '../middlewares/validate.js';
import { AppError } from '../utils/app-error.js';
import { createServiceRequestController } from '../controllers/service-request.controller.js';
import { emptyQuerySchema } from '../validators/auth.validator.js';
import {
  cancelRequestSchema,
  quotationDecisionSchema,
  pageQuerySchema,
} from '../validators/customer.validator.js';
import {
  createServiceRequestSchema,
  listServiceRequestQuerySchema,
  requestIdParamSchema,
} from '../validators/service-request.validator.js';

export function createServiceRequestRoutes(service, sessionService) {
  const router = Router();
  const controller = createServiceRequestController(service);

  // #1 Danh mục dịch vụ công khai (Guest hoặc Customer đều xem được)
  router.get('/services', validate({ query: emptyQuerySchema }), controller.listServices);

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
    validate({ query: emptyQuerySchema }),
    controller.getDashboard
  );

  // #24 Tuyến yêu cầu sửa chữa bắt buộc đăng nhập (Customer)
  router.post(
    '/requests',
    authenticate(sessionService),
    customerOnly,
    validate({ body: createServiceRequestSchema, query: emptyQuerySchema }),
    controller.createRequest
  );
  router.get(
    '/requests',
    authenticate(sessionService),
    customerOnly,
    validate({ query: listServiceRequestQuerySchema }),
    controller.listMyRequests
  );
  router.get(
    '/requests/:id',
    authenticate(sessionService),
    customerOnly,
    validate({ params: requestIdParamSchema, query: emptyQuerySchema }),
    controller.getMyRequestDetail
  );
  router.post(
    '/requests/:id/cancel',
    authenticate(sessionService),
    customerOnly,
    validate({ params: requestIdParamSchema, body: cancelRequestSchema, query: emptyQuerySchema }),
    controller.cancelMyRequest
  );

  // #25 Xem & Phê duyệt / Từ chối báo giá (Quotation Review & Decision)
  router.get(
    '/quotations',
    authenticate(sessionService),
    customerOnly,
    validate({ query: emptyQuerySchema }),
    controller.listMyQuotations
  );
  router.post(
    '/quotations/:id/decision',
    authenticate(sessionService),
    customerOnly,
    validate({ params: requestIdParamSchema, body: quotationDecisionSchema, query: emptyQuerySchema }),
    controller.decideQuotation
  );

  // #26 Lịch sử sửa chữa (Service History)
  router.get(
    '/history',
    authenticate(sessionService),
    customerOnly,
    validate({ query: pageQuerySchema }),
    controller.listMyServiceHistory
  );

  return router;
}
