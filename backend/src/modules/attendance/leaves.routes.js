import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { ok } from '../../shared/utils/response.js';

// Người thao tác lấy từ phiên đăng nhập (không từ body).
const actorOf = (req) => ({
  userId: String(req.auth.account.user_id),
  roleCode: req.auth.account.role?.role_code,
  permissions: req.auth.permissions ?? new Set(),
});
const P = PERMISSIONS;

/**
 * /attendance/leaves — nghỉ theo ca của NVVP (mount TRƯỚC /attendance). Không có đơn xin nghỉ:
 * quản lý ghi / hủy nghỉ kèm lý do (attendance.manage, giống ghi nhận công hộ); nhân viên chỉ xem của mình.
 */
export function createLeaveRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canClock = requirePermission(P.ATTENDANCE_CLOCK_OWN);
  const canRead = requireAnyPermission(P.ATTENDANCE_MANAGE, P.ATTENDANCE_READ_ALL);
  const canManage = requirePermission(P.ATTENDANCE_MANAGE);

  router.get('/me', canClock, ok('LEAVES_RETRIEVED', 'Đã lấy danh sách nghỉ phép của bạn.', (req) => service.listMine(actorOf(req), req.query)));
  router.get('/', canRead, ok('LEAVES_RETRIEVED', 'Đã lấy danh sách nghỉ phép.', (req) => service.list(req.query)));
  router.post('/', canManage, ok('LEAVE_RECORDED', 'Đã ghi nhận nghỉ phép.', (req) => service.create(actorOf(req), req.body), 201));
  router.delete('/:id', canManage, ok('LEAVE_CANCELLED', 'Đã hủy nghỉ phép.', (req) => service.cancel(actorOf(req), req.params.id, req.body)));
  return router;
}
