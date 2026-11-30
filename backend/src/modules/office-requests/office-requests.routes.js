import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission } from '../../shared/middlewares/authorize.js';
import { OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests — văn phòng: tìm / xem mọi đơn, đặt hộ hotline, hủy đơn, tạo đơn khắc phục.
// GET / (hàng chờ nghiệm thu, bảo hành) nằm ở office-reviews; :id/candidates, :id/assign ở dispatch.
export function createOfficeRequestsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // Việc văn phòng (xem + thao tác): request.read.all hoặc request.manage. Giao / đổi thợ ở dispatch.routes.js.
  const canWork = requireAnyPermission(...OFFICE_WORK_PERMISSIONS);
  // Id nhân viên đang đăng nhập (lấy từ token).
  const me = (req) => req.auth.account.user_id;

  // Khai báo /all trước /:id để không bị hiểu là ID đơn.
  router.get('/all', canWork, asyncHandler(async (req, res) =>
    success(res, { code: 'OFFICE_REQUESTS_RETRIEVED', message: 'Đã lấy danh sách đơn.', data: await service.listRequests(req.query) })));
  // Chi tiết một đơn (kèm thẻ bảo hành).
  router.get('/:id', canWork, asyncHandler(async (req, res) =>
    success(res, { code: 'OFFICE_REQUEST_RETRIEVED', message: 'Đã lấy chi tiết đơn.', data: await service.getRequest(req.params.id) })));
  // Đặt đơn hộ khách gọi hotline.
  router.post('/', canWork, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'REQUEST_CREATED', message: 'Đã tạo đơn.', data: await service.createForCustomer(me(req), req.body) })));
  // Văn phòng hủy đơn.
  router.post('/:id/cancel', canWork, asyncHandler(async (req, res) =>
    success(res, { code: 'REQUEST_CANCELLED', message: 'Đã hủy đơn.', data: await service.cancelRequest(me(req), req.params.id, req.body) })));
  // Tạo đơn khắc phục cho đơn đã hoàn thành.
  router.post('/:id/rework', canWork, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'REWORK_CREATED', message: 'Đã tạo đơn khắc phục.', data: await service.createRework(me(req), req.params.id, req.body) })));
  return router;
}
