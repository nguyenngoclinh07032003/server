import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests — bước văn phòng (nhân viên văn phòng, quản lý, admin có quyền request.manage).
export function createOfficeReviewsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.REQUEST_MANAGE));
  const me = (req) => req.auth.account.user_id;

  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'OFFICE_QUEUE_RETRIEVED', message: 'Office queue retrieved.', data: await service.listQueue(req.query) })));
  router.post('/:id/acceptance', asyncHandler(async (req, res) =>
    success(res, { code: 'ACCEPTANCE_APPROVED', message: 'Request accepted.', data: await service.decideAcceptance(me(req), req.params.id, req.body) })));
  router.post('/:id/warranty-decision', asyncHandler(async (req, res) =>
    success(res, { code: 'WARRANTY_DECIDED', message: 'Warranty decision recorded.', data: await service.decideWarranty(me(req), req.params.id, req.body) })));
  return router;
}
