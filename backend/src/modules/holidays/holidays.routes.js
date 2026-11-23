import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

const P = PERMISSIONS;

// /attendance/holidays — quản lý ngày lễ (mount TRƯỚC /attendance để không bị /:id bắt nhầm).
// Xem: cấu hình chấm công hoặc xem bảng công; thêm / xóa: cấu hình chấm công.
export function createHolidayRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requireAnyPermission(P.ATTENDANCE_CONFIG_MANAGE, P.ATTENDANCE_READ_ALL);
  const canManage = requirePermission(P.ATTENDANCE_CONFIG_MANAGE);
  router.get('/', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'HOLIDAYS_RETRIEVED', message: 'Public holidays retrieved.', data: await service.list(req.query) })));
  router.post('/', canManage, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'HOLIDAY_CREATED', message: 'Public holiday created.', data: await service.create(String(req.auth.account.user_id), req.body) })));
  router.delete('/:date', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'HOLIDAY_DELETED', message: 'Public holiday deleted.', data: await service.remove(req.params.date) })));
  return router;
}

// GET /config/holidays?from&to — công khai (app / web tô xám ngày không đặt được).
export function createPublicHolidayRoutes(service) {
  const router = Router();
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'HOLIDAYS_RETRIEVED', message: 'Public holidays retrieved.', data: await service.list(req.query) })));
  return router;
}
