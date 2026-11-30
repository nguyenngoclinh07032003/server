import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { OFFICE_WORK_PERMISSIONS, PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/dispatch/settings — chế độ điều phối. Văn phòng xem được (biết đơn có tự giao không);
// chỉ người điều phối (request.manage) bật / tắt tự động bắn đơn.
export function createDispatchSettingsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // Xem cờ tự động phân công.
  router.get('/', requireAnyPermission(...OFFICE_WORK_PERMISSIONS), asyncHandler(async (_req, res) =>
    success(res, { code: 'DISPATCH_SETTINGS', message: 'Đã lấy cài đặt điều phối.', data: await service.getDispatchSettings() })));
  // Bật / tắt tự động phân công.
  router.put('/', requirePermission(PERMISSIONS.REQUEST_MANAGE), asyncHandler(async (req, res) =>
    success(res, { code: 'DISPATCH_SETTINGS_UPDATED', message: 'Đã cập nhật cài đặt điều phối.',
      data: await service.updateDispatchSettings(req.auth.account.user_id, req.body) })));
  return router;
}
