import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { OFFICE_WORK_PERMISSIONS, PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/receivables — công nợ phải thu. Xem: request.read.all hoặc request.manage;
// ghi nhắc nợ / đổi hạn trả: request.manage (người chỉ có quyền xem không ghi được).
export function createReceivablesRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyPermission(...OFFICE_WORK_PERMISSIONS));
  const canManage = requirePermission(PERMISSIONS.REQUEST_MANAGE);
  const me = (req) => req.auth.account.user_id;

  // Danh sách đơn còn nợ.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'RECEIVABLES_RETRIEVED', message: 'Đã lấy danh sách công nợ.', data: await service.list(req.query) })));
  // Chi tiết công nợ một đơn kèm nhật ký nhắc nợ.
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'RECEIVABLE_RETRIEVED', message: 'Đã lấy chi tiết công nợ.', data: await service.get(req.params.id) })));
  // Ghi một lần nhắc nợ (cần request.manage).
  router.post('/:id/follow-ups', canManage, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'RECEIVABLE_FOLLOW_UP_RECORDED', message: 'Đã ghi nhận theo dõi công nợ.', data: await service.addFollowUp(me(req), req.params.id, req.body) })));
  return router;
}
