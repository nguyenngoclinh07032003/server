import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /technician/handovers — thợ xem tiền mặt đang giữ và nộp về văn phòng.
export function createTechnicianHandoverRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED);
  const canWrite = requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED);
  const me = (req) => req.auth.account.user_id;

  // Khai báo /pending trước để không bị hiểu là ID.
  router.get('/pending', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'PENDING_CASH_RETRIEVED', message: 'Pending cash retrieved.', data: await service.listPendingCash(me(req)) })));
  router.get('/', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVERS_RETRIEVED', message: 'Handovers retrieved.', data: await service.listMine(me(req), req.query) })));
  router.post('/', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'HANDOVER_SUBMITTED', message: 'Cash handover submitted.', data: await service.submit(me(req), req.body) })));
  return router;
}

// /office/handovers — văn phòng (request.read.all hoặc request.manage) đối soát và xác nhận / từ chối tiền thợ nộp.
export function createOfficeHandoverRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyPermission(...OFFICE_WORK_PERMISSIONS));
  const me = (req) => req.auth.account.user_id;

  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVERS_RETRIEVED', message: 'Handovers retrieved.', data: await service.listForOffice(req.query) })));
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVER_RETRIEVED', message: 'Handover retrieved.', data: await service.getForOffice(req.params.id) })));
  router.post('/:id/confirm', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVER_CONFIRMED', message: 'Cash handover confirmed.', data: await service.confirm(me(req), req.params.id, req.body) })));
  router.post('/:id/reject', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVER_REJECTED', message: 'Cash handover rejected.', data: await service.reject(me(req), req.params.id, req.body) })));
  return router;
}
