import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests/:id/candidates, /assignments, /assign, /support-technicians — điều phối: xem thợ phù hợp,
// lịch sử phân công, gán / đổi thợ chính, thêm / gỡ thợ phụ.
// Chỉ request.manage (MANAGER mặc định). OFFICE_STAFF có request.read.all: làm việc văn phòng nhưng không điều phối.
// Quyền gắn ở từng route, không ở router.use: router này dùng chung tiền tố /office/requests với các router
// khác, gắn ở router.use sẽ chặn nhầm cả /office/requests/all của OFFICE_STAFF.
export function createDispatchRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canDispatch = requirePermission(PERMISSIONS.REQUEST_MANAGE);

  // Xem thợ phù hợp cho đơn (đã xếp hạng).
  router.get('/:id/candidates', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'CANDIDATES_RETRIEVED', message: 'Technician candidates retrieved.', data: await service.listCandidates(req.params.id) })));
  // Lịch sử phân công của đơn (kèm lý do nội bộ office_note) — chỉ người điều phối.
  router.get('/:id/assignments', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'ASSIGNMENTS_RETRIEVED', message: 'Assignment history retrieved.', data: await service.listAssignments(req.params.id) })));
  // Gán thợ cho đơn chờ thợ, hoặc đổi thợ khi thợ cũ chưa xuất phát.
  router.post('/:id/assign', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_ASSIGNED', message: 'Technician assigned.', data: await service.assignTechnician(req.auth.account.user_id, req.params.id, req.body) })));
  // Gán cả đội (thợ chính + thợ phụ) cho đơn chờ thợ trong 1 lần.
  router.post('/:id/assign-team', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'TEAM_ASSIGNED', message: 'Technician team assigned.', data: await service.assignTeam(req.auth.account.user_id, req.params.id, req.body) })));
  // Thêm thợ phụ (phụ trách một số danh mục dịch vụ của đơn) khi đơn đã có thợ chính.
  router.post('/:id/support-technicians', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'SUPPORT_TECHNICIAN_ADDED', message: 'Support technician added.', data: await service.addSupportTechnician(req.auth.account.user_id, req.params.id, req.body) })));
  // Gỡ thợ phụ khỏi đơn.
  router.delete('/:id/support-technicians/:technicianId', canDispatch, asyncHandler(async (req, res) =>
    success(res, { code: 'SUPPORT_TECHNICIAN_REMOVED', message: 'Support technician removed.', data: await service.removeSupportTechnician(req.auth.account.user_id, req.params) })));
  return router;
}
