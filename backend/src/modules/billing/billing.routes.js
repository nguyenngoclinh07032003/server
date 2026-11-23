// Router của Express: đối tượng gom các đường dẫn API (URL) và hàm xử lý tương ứng.
import { Router } from 'express';
// Middleware kiểm tra đăng nhập: đọc access token ở header Authorization, hợp lệ thì gắn req.auth (ai đang gọi).
import { authenticate } from '../../shared/middlewares/authenticate.js';
// requirePermission: bắt buộc có đúng 1 mã quyền; requireAnyPermission: chỉ cần có 1 trong nhiều mã quyền (không có -> 403).
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
// PERMISSIONS: danh sách mã quyền; OFFICE_WORK_PERMISSIONS: nhóm quyền làm việc văn phòng (xem mọi đơn / quản lý đơn).
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
// Bọc hàm async: nếu service ném lỗi thì chuyển lỗi về error-handler chung (không làm sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';

// Hóa đơn của thợ: GET /technician/jobs/:id/bill (id = assignment_id như các route thợ khác).
// service: billing service (nghiệp vụ hóa đơn / thanh toán); sessionService: dùng để kiểm tra token đăng nhập.
export function createTechnicianBillingRoutes(service, sessionService) {
  // Tạo một router rỗng để gắn các API của thợ bên dưới.
  const router = Router();
  // Mọi API bên dưới đều bắt buộc đăng nhập; chưa đăng nhập hoặc token hết hạn -> 401.
  router.use(authenticate(sessionService));
  // GET /technician/jobs/:id/bill: thợ xem hóa đơn việc mình làm để biết cần thu bao nhiêu tiền mặt.
  // Cần quyền "xem đơn được phân công"; user_id lấy từ token, service kiểm tra việc có đúng của thợ này không.
  router.get('/:id/bill', requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'BILL_RETRIEVED', message: 'Bill retrieved.', data: await service.getTechnicianBill(req.auth.account.user_id, req.params.id) })));
  // Thợ xác nhận đã nhận tiền mặt (khách bấm "đã trả tiền mặt" chỉ tạo khoản chờ xác nhận).
  // POST /technician/jobs/:id/payments/confirm-cash: cần quyền "cập nhật lượt sửa được phân công".
  router.post('/:id/payments/confirm-cash', requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'CASH_CONFIRMED', message: 'Cash payment confirmed.', data: await service.confirmCashByTechnician(req.auth.account.user_id, req.params.id) })));
  // Trả router để routes.js gắn vào đường dẫn /technician/jobs.
  return router;
}

// Văn phòng xem hóa đơn + lịch sử thanh toán; xác nhận thanh toán tay (webhook lỗi, khách ghi sai nội dung, nộp tiền mặt tại quầy).
// Gắn ở /office/requests trong routes.js.
export function createOfficePaymentRoutes(service, sessionService) {
  // Router rỗng cho các API thanh toán của văn phòng.
  const router = Router();
  // Bắt buộc đăng nhập cho mọi API bên dưới.
  router.use(authenticate(sessionService));
  // GET /office/requests/:id/bill: hóa đơn + lịch sử thanh toán (có mã giao dịch, ghi chú) để đối soát.
  // Chỉ cần có 1 trong các quyền văn phòng; văn phòng xem được mọi đơn nên không truyền user_id.
  router.get('/:id/bill', requireAnyPermission(...OFFICE_WORK_PERMISSIONS), asyncHandler(async (req, res) =>
    success(res, { code: 'BILL_RETRIEVED', message: 'Bill retrieved.', data: await service.getOfficeBill(req.params.id) })));
  // POST /office/requests/:id/payments/confirm: văn phòng ghi nhận tay một khoản tiền mặt / chuyển khoản.
  // user_id của nhân viên được lưu làm người ghi / người nhận tiền; req.body chứa method + note.
  router.post('/:id/payments/confirm', requireAnyPermission(...OFFICE_WORK_PERMISSIONS), asyncHandler(async (req, res) =>
    success(res, { code: 'PAYMENT_CONFIRMED', message: 'Payment recorded.', data: await service.officeConfirmPayment(req.auth.account.user_id, req.params.id, req.body) })));
  // Tra soát payOS (webhook trễ / mất): hỏi payOS, ghi nhận giao dịch chưa có, đủ tiền thì tự động nghiệm thu.
  router.post('/:id/payments/check-payos', requireAnyPermission(...OFFICE_WORK_PERMISSIONS), asyncHandler(async (req, res) =>
    success(res, { code: 'PAYOS_CHECKED', message: 'payOS transactions checked.', data: await service.officeCheckPayos(req.auth.account.user_id, req.params.id) })));
  // Trả router để routes.js gắn vào /office/requests.
  return router;
}

// Hóa đơn & thanh toán của khách (gắn cùng tiền tố /customer/requests). Khách chỉ thấy đơn của mình (service kiểm tra).
export function createCustomerBillingRoutes(service, sessionService) {
  // Router rỗng cho các API hóa đơn / thanh toán của khách.
  const router = Router();
  // Bắt buộc đăng nhập cho mọi API bên dưới.
  router.use(authenticate(sessionService));
  // canRead: chỉ cho người có quyền "xem đơn của chính mình" (khách hàng) đi tiếp.
  const canRead = requirePermission(PERMISSIONS.REQUEST_READ_OWN);
  // canWrite: chỉ cho người có quyền "tạo / thao tác đơn của chính mình" đi tiếp.
  const canWrite = requirePermission(PERMISSIONS.REQUEST_CREATE_OWN);
  // me(req): lấy id tài khoản đang đăng nhập từ token (không tin id do app gửi lên) — viết gọn cho 4 API dưới.
  const me = (req) => req.auth.account.user_id;

  // GET /customer/requests/:id/bill: hóa đơn chi tiết + tình trạng thanh toán (màn thanh toán của app).
  router.get('/:id/bill', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'BILL_RETRIEVED', message: 'Bill retrieved.', data: await service.getBill(me(req), req.params.id) })));
  // PATCH /customer/requests/:id/payment-method: khách đổi cách trả (tiền mặt <-> chuyển khoản VietQR).
  router.patch('/:id/payment-method', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PAYMENT_METHOD_UPDATED', message: 'Payment method updated.', data: await service.choosePaymentMethod(me(req), req.params.id, req.body) })));
  // POST /customer/requests/:id/payments/vietqr: tạo (hoặc lấy lại) link payOS + mã QR để khách chuyển khoản.
  // status 201 = "đã tạo mới" (chuẩn HTTP khi tạo bản ghi).
  router.post('/:id/payments/vietqr', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'VIETQR_CREATED', message: 'Bank transfer code created.', data: await service.createVietQr(me(req), req.params.id) })));
  // POST /customer/requests/:id/payments/confirm: nút "Tôi đã trả tiền mặt" -> chỉ tạo khoản chờ thợ / văn phòng xác nhận.
  router.post('/:id/payments/confirm', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PAYMENT_CONFIRMED', message: 'Payment recorded.', data: await service.confirmPayment(me(req), req.params.id, req.body) })));
  // Trả router để routes.js gắn vào /customer/requests (cùng tiền tố với API đơn của khách).
  return router;
}
