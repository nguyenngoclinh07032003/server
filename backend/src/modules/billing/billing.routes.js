import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Hóa đơn của thợ: GET /technician/jobs/:id/bill (id = assignment_id như các route thợ khác).
// service: billing service (nghiệp vụ hóa đơn / thanh toán); sessionService: dùng để kiểm tra token đăng nhập.
export function createTechnicianBillingRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // Thợ xem hóa đơn của việc mình được phân công.
  router.get('/:id/bill', requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'BILL_RETRIEVED', message: 'Đã lấy hóa đơn.', data: await service.getTechnicianBill(req.auth.account.user_id, req.params.id) })));
  // Thợ xác nhận đã nhận tiền mặt (khách bấm "đã trả tiền mặt" chỉ tạo khoản chờ xác nhận).
  router.post('/:id/payments/confirm-cash', requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'CASH_CONFIRMED', message: 'Đã xác nhận thanh toán tiền mặt.', data: await service.confirmCashByTechnician(req.auth.account.user_id, req.params.id) })));
  return router;
}

// Văn phòng xem hóa đơn + lịch sử thanh toán; xác nhận thanh toán tay (webhook lỗi, khách ghi sai nội dung, nộp tiền mặt tại quầy).
// Gắn ở /office/requests trong routes.js.
export function createOfficePaymentRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // Văn phòng xem hóa đơn + thanh toán của đơn (id = request_id).
  router.get('/:id/bill', requireAnyPermission(...OFFICE_WORK_PERMISSIONS), asyncHandler(async (req, res) =>
    success(res, { code: 'BILL_RETRIEVED', message: 'Đã lấy hóa đơn.', data: await service.getOfficeBill(req.params.id) })));
  // Văn phòng ghi nhận / xác nhận thanh toán tay.
  router.post('/:id/payments/confirm', requireAnyPermission(...OFFICE_WORK_PERMISSIONS), asyncHandler(async (req, res) =>
    success(res, { code: 'PAYMENT_CONFIRMED', message: 'Đã ghi nhận thanh toán.', data: await service.officeConfirmPayment(req.auth.account.user_id, req.params.id, req.body) })));
  // Tra soát payOS (webhook trễ / mất): hỏi payOS, ghi nhận giao dịch chưa có, đủ tiền thì tự động nghiệm thu.
  router.post('/:id/payments/check-payos', requireAnyPermission(...OFFICE_WORK_PERMISSIONS), asyncHandler(async (req, res) =>
    success(res, { code: 'PAYOS_CHECKED', message: 'Đã kiểm tra giao dịch payOS.', data: await service.officeCheckPayos(req.auth.account.user_id, req.params.id) })));
  return router;
}

// Hóa đơn & thanh toán của khách (gắn cùng tiền tố /customer/requests). Khách chỉ thấy đơn của mình (service kiểm tra).
export function createCustomerBillingRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requirePermission(PERMISSIONS.REQUEST_READ_OWN);
  const canWrite = requirePermission(PERMISSIONS.REQUEST_CREATE_OWN);
  const me = (req) => req.auth.account.user_id;

  // Khách xem hóa đơn đơn của mình.
  router.get('/:id/bill', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'BILL_RETRIEVED', message: 'Đã lấy hóa đơn.', data: await service.getBill(me(req), req.params.id) })));
  // Khách chọn phương thức thanh toán.
  router.patch('/:id/payment-method', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PAYMENT_METHOD_UPDATED', message: 'Đã cập nhật phương thức thanh toán.', data: await service.choosePaymentMethod(me(req), req.params.id, req.body) })));
  // Tạo link chuyển khoản payOS (mã VietQR) cho số tiền còn thiếu.
  router.post('/:id/payments/vietqr', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'VIETQR_CREATED', message: 'Đã tạo mã chuyển khoản.', data: await service.createVietQr(me(req), req.params.id) })));
  // Khách báo đã trả tiền mặt (chỉ tạo khoản chờ thợ / văn phòng xác nhận; chuyển khoản do payOS tự xác nhận).
  router.post('/:id/payments/confirm', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PAYMENT_CONFIRMED', message: 'Đã ghi nhận thanh toán.', data: await service.confirmPayment(me(req), req.params.id, req.body) })));
  return router;
}
