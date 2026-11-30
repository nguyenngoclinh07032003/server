import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests/:id/follow-up-visit — xếp / đổi lịch lượt tái khám. Có giao thợ nên dùng quyền điều phối (request.manage)
// như POST /office/requests/:id/assign. Gắn quyền ở từng route vì router dùng chung tiền tố /office/requests.
export function createFollowUpVisitRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canManage = requirePermission(PERMISSIONS.REQUEST_MANAGE);
  // Id nhân viên đang đăng nhập (lấy từ token).
  const me = (req) => req.auth.account.user_id;

  // Xếp lượt tái khám mới cho đơn (201).
  router.post('/:id/follow-up-visit', canManage, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'FOLLOW_UP_SCHEDULED', message: 'Đã lên lịch lượt sửa tiếp.', data: await service.scheduleFollowUp(me(req), req.params.id, req.body) })));
  // Đổi giờ / đổi thợ của lượt tái khám chưa bắt đầu.
  router.patch('/:id/follow-up-visit', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'FOLLOW_UP_RESCHEDULED', message: 'Đã cập nhật lượt sửa tiếp.', data: await service.rescheduleFollowUp(me(req), req.params.id, req.body) })));
  return router;
}
