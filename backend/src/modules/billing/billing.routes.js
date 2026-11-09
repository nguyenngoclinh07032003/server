import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Hóa đơn của thợ: GET /technician/jobs/:id/bill (id = assignment_id như các route thợ khác).
export function createTechnicianBillingRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.get('/:id/bill', requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'BILL_RETRIEVED', message: 'Đã tải hóa đơn.', data: await service.getTechnicianBill(req.auth.account.user_id, req.params.id) })));
  return router;
}

// Hóa đơn & thanh toán của khách (gắn cùng tiền tố /customer/requests). Khách chỉ thấy đơn của mình (service kiểm tra).
export function createCustomerBillingRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requirePermission(PERMISSIONS.REQUEST_READ_OWN);
  const canWrite = requirePermission(PERMISSIONS.REQUEST_CREATE_OWN);
  const me = (req) => req.auth.account.user_id;

  router.get('/:id/bill', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'BILL_RETRIEVED', message: 'Đã tải hóa đơn.', data: await service.getBill(me(req), req.params.id) })));
  router.patch('/:id/payment-method', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PAYMENT_METHOD_UPDATED', message: 'Đã đổi phương thức thanh toán.', data: await service.choosePaymentMethod(me(req), req.params.id, req.body) })));
  router.post('/:id/payments/vietqr', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'VIETQR_CREATED', message: 'Đã tạo mã chuyển khoản.', data: await service.createVietQr(me(req), req.params.id) })));
  router.post('/:id/payments/confirm', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PAYMENT_CONFIRMED', message: 'Đã ghi nhận thanh toán.', data: await service.confirmPayment(me(req), req.params.id, req.body) })));
  return router;
}
