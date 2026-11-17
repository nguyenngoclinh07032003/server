import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests/:id/candidates, /office/requests/:id/assign — điều phối: xem thợ phù hợp và gán / đổi thợ.
// Chỉ request.manage (MANAGER mặc định). OFFICE_STAFF có request.read.all: làm việc văn phòng nhưng không điều phối.
// Quyền gắn ở từng route, không ở router.use: router này dùng chung tiền tố /office/requests với các router
// khác, gắn ở router.use sẽ chặn nhầm cả /office/requests/all của OFFICE_STAFF.
export function createDispatchRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canDispatch = requirePermission(PERMISSIONS.REQUEST_MANAGE);

  router.get('/:id/candidates', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'CANDIDATES_RETRIEVED', message: 'Technician candidates retrieved.', data: await service.listCandidates(req.params.id) })));
  router.post('/:id/assign', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_ASSIGNED', message: 'Technician assigned.', data: await service.assignTechnician(req.auth.account.user_id, req.params.id, req.body) })));
  return router;
}
