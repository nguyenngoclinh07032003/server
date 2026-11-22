import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission } from '../../shared/middlewares/authorize.js';
import { OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/receivables — công nợ phải thu. Như /office/handovers: văn phòng (request.read.all hoặc request.manage).
export function createReceivablesRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyPermission(...OFFICE_WORK_PERMISSIONS));
  const me = (req) => req.auth.account.user_id;

  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'RECEIVABLES_RETRIEVED', message: 'Receivables retrieved.', data: await service.list(req.query) })));
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'RECEIVABLE_RETRIEVED', message: 'Receivable retrieved.', data: await service.get(req.params.id) })));
  router.post('/:id/follow-ups', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'RECEIVABLE_FOLLOW_UP_RECORDED', message: 'Receivable follow-up recorded.', data: await service.addFollowUp(me(req), req.params.id, req.body) })));
  return router;
}
