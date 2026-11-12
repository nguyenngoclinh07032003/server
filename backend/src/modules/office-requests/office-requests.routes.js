import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests — văn phòng (quyền request.manage): tìm / xem mọi đơn, đặt hộ hotline, hủy đơn, tạo đơn khắc phục.
// GET / (hàng chờ nghiệm thu, bảo hành) nằm ở office-reviews; :id/candidates, :id/assign ở dispatch.
export function createOfficeRequestsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.REQUEST_MANAGE));
  const me = (req) => req.auth.account.user_id;

  // Khai báo /all trước /:id để không bị hiểu là ID đơn.
  router.get('/all', asyncHandler(async (req, res) =>
    success(res, { code: 'OFFICE_REQUESTS_RETRIEVED', message: 'Requests retrieved.', data: await service.listRequests(req.query) })));
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'OFFICE_REQUEST_RETRIEVED', message: 'Request retrieved.', data: await service.getRequest(req.params.id) })));
  router.post('/', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'REQUEST_CREATED', message: 'Request created.', data: await service.createForCustomer(me(req), req.body) })));
  router.post('/:id/cancel', asyncHandler(async (req, res) =>
    success(res, { code: 'REQUEST_CANCELLED', message: 'Request cancelled.', data: await service.cancelRequest(me(req), req.params.id, req.body) })));
  router.post('/:id/rework', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'REWORK_CREATED', message: 'Rework request created.', data: await service.createRework(me(req), req.params.id, req.body) })));
  return router;
}
