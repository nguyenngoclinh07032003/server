import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests/:id/candidates, /office/requests/:id/assign — văn phòng (quyền request.manage) xem thợ phù hợp và gán / đổi thợ.
export function createDispatchRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.REQUEST_MANAGE));

  router.get('/:id/candidates', asyncHandler(async (req, res) =>
    success(res, { code: 'CANDIDATES_RETRIEVED', message: 'Technician candidates retrieved.', data: await service.listCandidates(req.params.id) })));
  router.post('/:id/assign', asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_ASSIGNED', message: 'Technician assigned.', data: await service.assignTechnician(req.auth.account.user_id, req.params.id, req.body) })));
  return router;
}
