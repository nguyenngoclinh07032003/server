import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// ID người đang thao tác (dạng chuỗi).
const actorId = (req) => String(req.auth.account.user_id);
// Bọc hàm xử lý: chạy run(req) rồi trả envelope success với mã / thông điệp cho trước.
const ok = (code, message, run, status = 200) => asyncHandler(async (req, res) =>
  success(res, { status, code, message, data: await run(req) }));

/**
 * /salaries/config — cấu hình lương: chính sách theo chức vụ + ghi đè riêng theo nhân viên
 * (đơn giá ca, phụ cấp, thưởng chuyên cần). Xem: salary.config.read hoặc .manage; sửa: salary.config.manage.
 */
export function createSalaryConfigRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requireAnyPermission(PERMISSIONS.SALARY_CONFIG_READ, PERMISSIONS.SALARY_CONFIG_MANAGE);
  const canManage = requirePermission(PERMISSIONS.SALARY_CONFIG_MANAGE);

  // Mỗi nhóm: GET /current (đang áp dụng), GET / (lịch sử, lọc theo người / chức vụ), POST, PATCH /:id, DELETE /:id.
  const crud = (path, name, h) => {
    router.get(`/${path}/current`, canRead, ok(`${name}_CURRENT_RETRIEVED`, 'Current configuration retrieved.', (req) => h.current(req.query)));
    router.get(`/${path}`, canRead, ok(`${name}_LIST_RETRIEVED`, 'Configuration history retrieved.', (req) => h.list(req.query)));
    router.post(`/${path}`, canManage, ok(`${name}_CREATED`, 'Configuration created.', (req) => h.create(actorId(req), req.body), 201));
    router.patch(`/${path}/:id`, canManage, ok(`${name}_UPDATED`, 'Configuration updated.', (req) => h.update(actorId(req), req.params.id, req.body)));
    router.delete(`/${path}/:id`, canManage, ok(`${name}_DELETED`, 'Configuration deleted.', async (req) => { await h.remove(req.params.id); return null; }));
  };

  crud('position-policies', 'POSITION_POLICY', {
    current: service.positionPoliciesCurrent, list: service.listPositionPolicies,
    create: service.createPositionPolicy, update: service.updatePositionPolicy, remove: service.deletePositionPolicy,
  });
  crud('shift-rates', 'SHIFT_RATE', {
    current: service.shiftRatesCurrent, list: service.listShiftRates,
    create: service.createShiftRate, update: service.updateShiftRate, remove: service.deleteShiftRate,
  });
  crud('allowances', 'ALLOWANCE', {
    current: service.allowancesCurrent, list: service.listAllowances,
    create: service.createAllowance, update: service.updateAllowance, remove: service.deleteAllowance,
  });
  crud('attendance-bonuses', 'ATTENDANCE_BONUS', {
    current: service.attendanceBonusesCurrent, list: service.listAttendanceBonuses,
    create: service.createAttendanceBonus, update: service.updateAttendanceBonus, remove: service.deleteAttendanceBonus,
  });
  return router;
}
