// Router của Express: đối tượng gom các đường dẫn API (URL) và hàm xử lý tương ứng.
import { Router } from 'express';
// Middleware kiểm tra đăng nhập: đọc access token ở header Authorization, hợp lệ thì gắn req.auth (ai đang gọi).
import { authenticate } from '../../shared/middlewares/authenticate.js';
// Middleware kiểm tra quyền: tài khoản phải có đúng mã quyền (permission_code) mới được đi tiếp, không thì trả 403.
import { requirePermission } from '../../shared/middlewares/authorize.js';
// Danh sách mã quyền dùng chung toàn hệ thống (vd. request.read.own = xem đơn của chính mình).
import { PERMISSIONS } from '../../shared/constants/permissions.js';
// Hàm tạo controller ("lễ tân") của đơn khách: nhận req, gọi service, trả res.
import { createCustomerRequestsController } from './customer-requests.controller.js';
// Bọc hàm async: nếu service ném lỗi thì chuyển lỗi về error-handler chung (không làm sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';

// Tạo bộ đường dẫn API cho đơn sửa chữa của KHÁCH (routes.js gắn ở /api/v1/customer/requests và đường dẫn cũ /customer-requests).
// service: "bộ não" xử lý nghiệp vụ đơn; sessionService: dùng để kiểm tra token đăng nhập.
export function createCustomerRequestsRoutes(service, sessionService) {
  // Tạo một router rỗng để gắn các API bên dưới.
  const router = Router();
  // Tạo controller từ service: các API dài dòng được đặt trong controller cho gọn.
  const controller = createCustomerRequestsController(service);

  // Mọi API bên dưới đều bắt buộc đăng nhập; chưa đăng nhập hoặc token hết hạn -> 401.
  router.use(authenticate(sessionService));
  // canRead: chỉ cho người có quyền "xem đơn của chính mình" (khách hàng) đi tiếp.
  const canRead = requirePermission(PERMISSIONS.REQUEST_READ_OWN);
  // canWrite: chỉ cho người có quyền "tạo / thao tác đơn của chính mình" đi tiếp.
  const canWrite = requirePermission(PERMISSIONS.REQUEST_CREATE_OWN);

  // POST /customer/requests: khách đặt đơn mới (app bấm "Đặt lịch").
  router.post('/', canWrite, controller.create);
  // POST /customer/requests/quote-preview: tính thử giá trước khi đặt (app hiện tạm tính, giảm giá, voucher).
  // req.auth.account.user_id = id tài khoản đang đăng nhập (lấy từ token, không tin id do app gửi lên).
  router.post('/quote-preview', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'QUOTE_PREVIEW', message: 'Price preview calculated.', data: await service.quotePreview(req.auth.account.user_id, req.body) })));
  // GET /customer/requests: danh sách đơn của khách (màn "Đơn của tôi").
  router.get('/', canRead, controller.list);
  // GET /customer/requests/:id: chi tiết một đơn; :id là mã đơn trên URL (service kiểm tra đơn có đúng của khách không).
  router.get('/:id', canRead, controller.detail);
  // PATCH /customer/requests/:id: khách sửa đơn khi đơn còn chờ (đổi giờ, ghi chú...).
  router.patch('/:id', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'REQUEST_UPDATED', message: 'Request updated.', data: await service.updatePendingRequest(req.auth.account.user_id, req.params.id, req.body) })));
  // GET /customer/requests/:id/tracking: thông tin thợ + vị trí để app hiện bản đồ "thợ đang đến".
  router.get('/:id/tracking', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'TRACKING_RETRIEVED', message: 'Technician and tracking information retrieved.', data: await service.getTracking(req.auth.account.user_id, req.params.id) })));
  // PATCH /customer/requests/:id/cancel: khách hủy đơn (chưa có thợ thì hủy lúc nào cũng được, có thợ thì phải trước giờ hẹn).
  router.patch('/:id/cancel', canWrite, controller.cancel);
  // POST /customer/requests/:id/quotation-decision: khách trả lời báo giá (đồng ý / yêu cầu báo lại / từ chối).
  router.post('/:id/quotation-decision', canWrite, controller.decideQuotation);
  // POST /customer/requests/:id/review: khách đánh giá thợ sau khi đơn hoàn thành (được cộng điểm).
  router.post('/:id/review', canWrite, controller.submitReview);
  // GET /customer/requests/:id/warranty-eligibility: kiểm tra đơn còn được bảo hành không + các khung giờ đặt được.
  router.get('/:id/warranty-eligibility', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'WARRANTY_ELIGIBILITY_RETRIEVED', message: 'Warranty eligibility retrieved.', data: await service.getWarrantyEligibility(req.auth.account.user_id, req.params.id) })));
  // POST /customer/requests/:id/warranty: khách gửi yêu cầu bảo hành -> tạo đơn bảo hành 0đ chờ văn phòng duyệt.
  // status: 201 = "đã tạo mới" (chuẩn HTTP khi tạo bản ghi).
  router.post('/:id/warranty', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'WARRANTY_REQUESTED', message: 'Warranty request submitted.', data: await service.requestWarranty(req.auth.account.user_id, req.params.id, req.body) })));

  // Trả router để routes.js gắn vào đường dẫn /customer/requests.
  return router;
}

// Sổ địa chỉ khách hàng dùng cho bước đặt lịch trên App.
// Gắn ở /api/v1/customer/addresses trong routes.js.
export function createCustomerAddressRoutes(service, sessionService) {
  // Router rỗng cho các API sổ địa chỉ.
  const router = Router();
  // Bắt buộc đăng nhập cho mọi API sổ địa chỉ.
  router.use(authenticate(sessionService));
  // Bắt buộc quyền "quản lý địa chỉ của chính mình" (khách hàng).
  router.use(requirePermission(PERMISSIONS.ADDRESS_MANAGE_OWN));
  // GET /customer/addresses: danh sách địa chỉ đã lưu của khách.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'ADDRESSES_RETRIEVED', message: 'Address book retrieved.', data: await service.listAddresses(req.auth.account.user_id) })));
  // POST /customer/addresses: thêm địa chỉ mới (trả 201 vì tạo bản ghi mới).
  router.post('/', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'ADDRESS_CREATED', message: 'Address added.', data: await service.addAddress(req.auth.account.user_id, req.body) })));
  // PATCH /customer/addresses/:id: sửa một địa chỉ (service kiểm tra địa chỉ có đúng của khách không).
  router.patch('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'ADDRESS_UPDATED', message: 'Address updated.', data: await service.updateAddress(req.auth.account.user_id, req.params.id, req.body) })));
  // DELETE /customer/addresses/:id: xóa một địa chỉ của khách.
  router.delete('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'ADDRESS_DELETED', message: 'Address deleted.', data: await service.deleteAddress(req.auth.account.user_id, req.params.id) })));
  // Trả router để routes.js gắn vào /customer/addresses.
  return router;
}
