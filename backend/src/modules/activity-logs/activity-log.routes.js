import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /admin/activity-logs — nhật ký thao tác người dùng. Dùng quyền account.read (mặc định chỉ ADMIN).
export function createActivityLogRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // Danh sách nhật ký, mới nhất trước (lọc theo type/action/entity/actor_id).
  router.get('/', requirePermission(PERMISSIONS.ACCOUNT_READ), asyncHandler(async (req, res) =>
    success(res, { code: 'ACTIVITY_LOGS_RETRIEVED', message: 'Đã lấy nhật ký hoạt động.', data: await service.list(req.query) })));
  return router;
}
