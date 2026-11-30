import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests/:id/candidates, /assign, /support-technicians — điều phối: xem thợ phù hợp, gán / đổi thợ chính,
// thêm / gỡ thợ phụ.
// Chỉ request.manage (MANAGER mặc định). OFFICE_STAFF có request.read.all: làm việc văn phòng nhưng không điều phối.
// Quyền gắn ở từng route, không ở router.use: router này dùng chung tiền tố /office/requests với các router
// khác, gắn ở router.use sẽ chặn nhầm cả /office/requests/all của OFFICE_STAFF.
export function createDispatchRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canDispatch = requirePermission(PERMISSIONS.REQUEST_MANAGE);

  // Xem thợ phù hợp cho đơn (đã xếp hạng).
  router.get('/:id/candidates', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'CANDIDATES_RETRIEVED', message: 'Đã lấy danh sách thợ phù hợp.', data: await service.listCandidates(req.params.id) })));
  // Gán thợ cho đơn chờ thợ, hoặc đổi thợ khi thợ cũ chưa xuất phát.
  router.post('/:id/assign', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_ASSIGNED', message: 'Đã gán thợ.', data: await service.assignTechnician(req.auth.account.user_id, req.params.id, req.body) })));
  // Gán cả đội (thợ chính + thợ phụ) cho đơn chờ thợ trong 1 lần.
  router.post('/:id/assign-team', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'TEAM_ASSIGNED', message: 'Đã gán đội thợ.', data: await service.assignTeam(req.auth.account.user_id, req.params.id, req.body) })));
  // Thêm thợ phụ (phụ trách một số danh mục dịch vụ của đơn) khi đơn đã có thợ chính.
  router.post('/:id/support-technicians', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'SUPPORT_TECHNICIAN_ADDED', message: 'Đã thêm thợ hỗ trợ.', data: await service.addSupportTechnician(req.auth.account.user_id, req.params.id, req.body) })));
  // Gỡ thợ phụ khỏi đơn.
  router.delete('/:id/support-technicians/:technicianId', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'SUPPORT_TECHNICIAN_REMOVED', message: 'Đã gỡ thợ hỗ trợ.', data: await service.removeSupportTechnician(req.auth.account.user_id, req.params) })));
  return router;
}
