import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/shifts — văn phòng xem ca + lịch theo ngày (request.read.all hoặc request.manage);
// tạo / sửa / hủy ca như điều phối thợ: chỉ request.manage.
export function createOfficeShiftRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requireAnyPermission(...OFFICE_WORK_PERMISSIONS);
  const canManage = requirePermission(PERMISSIONS.REQUEST_MANAGE);
  const me = (req) => req.auth.account.user_id;

  router.get('/schedule', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'SCHEDULE_RETRIEVED', message: 'Schedule retrieved.', data: await service.officeSchedule(req.query) })));
  // Danh sách ca trong khoảng ngày.
  router.get('/', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'SHIFTS_RETRIEVED', message: 'Shifts retrieved.', data: await service.listShifts(req.query) })));
  // Tạo ca cho thợ.
  router.post('/', canManage, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'SHIFT_CREATED', message: 'Shift created.', data: await service.createShift(me(req), req.body) })));
  // Sửa giờ / trạng thái ca (hủy ca cũng qua đây).
  router.patch('/:id', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'SHIFT_UPDATED', message: 'Shift updated.', data: await service.updateShift(me(req), req.params.id, req.body) })));
  return router;
}

// /technician/schedule — thợ xem ca + việc đã hẹn trong ngày của mình (tab Lịch trên app thợ).
export function createTechnicianScheduleRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.get('/', requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'SCHEDULE_RETRIEVED', message: 'Schedule retrieved.', data: await service.technicianSchedule(req.auth.account.user_id, req.query) })));
  return router;
}
