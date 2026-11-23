// Router, middleware xác thực/phân quyền RBAC và hàm chuẩn hóa response JSON.
import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Hợp đồng: docs/PROMPT_FE_CHAM_CONG_LUONG_V2.md mục 5. Người thao tác lấy từ phiên đăng nhập, không từ body.
// actorOf: rút gọn thông tin người gọi API (userId, roleCode, tập permissions) từ req.auth để truyền xuống service kiểm tra phạm vi.
const actorOf = (req) => ({
  userId: String(req.auth.account.user_id),
  roleCode: req.auth.account.role?.role_code,
  permissions: req.auth.permissions ?? new Set(),
});
// ok: hàm bọc gọn asyncHandler + success() tránh lặp lại try/catch và khung JSON ở mỗi route.
const ok = (code, message, run, status = 200) => asyncHandler(async (req, res) =>
  success(res, { status, code, message, data: await run(req) }));
// P: viết tắt cho PERMISSIONS để các dòng requirePermission ngắn gọn, dễ đọc.
const P = PERMISSIONS;

/** /shifts — danh mục ca văn phòng. Xem: cấu hình ca hoặc xem bảng công; sửa: cấu hình ca. */
export function createShiftRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requireAnyPermission(P.ATTENDANCE_CONFIG_MANAGE, P.ATTENDANCE_READ_ALL);
  const canManage = requirePermission(P.ATTENDANCE_CONFIG_MANAGE);
  // CRUD danh mục ca văn phòng (work_shift).
  router.get('/', canRead, ok('SHIFTS_RETRIEVED', 'Shifts retrieved.', () => service.list()));
  router.get('/:id', canRead, ok('SHIFT_RETRIEVED', 'Shift retrieved.', (req) => service.get(req.params.id)));
  router.post('/', canManage, ok('SHIFT_CREATED', 'Shift created.', (req) => service.create(actorOf(req).userId, req.body), 201));
  router.patch('/:id', canManage, ok('SHIFT_UPDATED', 'Shift updated.', (req) => service.update(actorOf(req).userId, req.params.id, req.body)));
  router.delete('/:id', canManage, ok('SHIFT_DELETED', 'Shift deleted.', async (req) => { await service.remove(req.params.id); return null; }));
  return router;
}

/** /attendance/periods — kỳ công (mount TRƯỚC /attendance để không bị /:id bắt nhầm). */
export function createAttendancePeriodRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requirePermission(P.SALARY_CONFIG_READ);
  const canManage = requirePermission(P.SALARY_CONFIG_MANAGE);
  // CRUD kỳ công theo tháng/năm (attendance_period).
  router.get('/', canRead, ok('PERIODS_RETRIEVED', 'Attendance periods retrieved.', (req) => service.listPeriods(req.query)));
  router.get('/:id', canRead, ok('PERIOD_RETRIEVED', 'Attendance period retrieved.', (req) => service.getPeriod(req.params.id)));
  router.post('/', canManage, ok('PERIOD_CREATED', 'Attendance period created.', (req) => service.createPeriod(actorOf(req).userId, req.body), 201));
  router.patch('/:id', canManage, ok('PERIOD_UPDATED', 'Attendance period updated.', (req) => service.updatePeriod(actorOf(req).userId, req.params.id, req.body)));
  router.delete('/:id', canManage, ok('PERIOD_DELETED', 'Attendance period deleted.', (req) => service.deletePeriod(req.params.id)));
  return router;
}

/** /attendance — vào ca, lưới chấm công, ghi nhận hộ, duyệt. Đường dẫn cố định khai báo trước /:id. */
export function createAttendanceRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // 4 nhóm quyền: tự chấm công (canClock), xem toàn công ty (canReadAll), ghi nhận hộ/đánh dấu nghỉ (canManage), duyệt ca (canReview).
  const canClock = requirePermission(P.ATTENDANCE_CLOCK_OWN);
  const canReadAll = requirePermission(P.ATTENDANCE_READ_ALL);
  const canManage = requirePermission(P.ATTENDANCE_MANAGE);
  const canReview = requirePermission(P.ATTENDANCE_REVIEW);

  // Các API nhân viên/thợ tự chấm công và xem bảng công cá nhân (/me/*, /check-in).
  router.get('/me/shift-options', canClock, ok('SHIFT_OPTIONS', 'Shift options retrieved.', (req) => service.myShiftOptions(actorOf(req))));
  router.get('/shift-options', canManage, ok('SHIFT_OPTIONS', 'Shift options retrieved.', (req) => service.shiftOptionsFor(actorOf(req), req.query)));
  router.post('/check-in', canClock, ok('CHECKED_IN', 'Checked in.', (req) => service.checkIn(actorOf(req), req.body), 201));
  router.get('/me', canClock, ok('ATTENDANCE_ME', 'Own attendance retrieved.', (req) => service.myGrid(actorOf(req), req.query)));
  // Các API quản lý xem danh sách chờ duyệt, xem lưới toàn công ty, chấm công hộ và duyệt/từ chối từng ca.
  router.get('/pending', canReview, ok('ATTENDANCE_PENDING', 'Pending shifts retrieved.', (req) => service.pending(req.query)));
  router.get('/', canReadAll, ok('ATTENDANCE_GRID', 'Attendance retrieved.', (req) => service.companyGrid(req.query)));
  router.post('/', canManage, ok('ATTENDANCE_RECORDED', 'Shifts recorded.', (req) => service.record(actorOf(req), req.body), 201));
  router.patch('/:id', canManage, ok('ATTENDANCE_DAY_UPDATED', 'Attendance day updated.', (req) => service.updateDay(actorOf(req), req.params.id, req.body)));
  router.delete('/:id/shifts/:entryId', canManage, ok('ATTENDANCE_SHIFT_REMOVED', 'Shift removed.',
    (req) => service.deleteEntry(actorOf(req), req.params.id, req.params.entryId)));
  router.post('/:id/shifts/:entryId/approve', canReview, ok('ATTENDANCE_SHIFT_APPROVED', 'Shift approved.',
    (req) => service.review(actorOf(req), req.params.id, req.params.entryId, 'approved')));
  router.post('/:id/shifts/:entryId/reject', canReview, ok('ATTENDANCE_SHIFT_REJECTED', 'Shift rejected.',
    (req) => service.review(actorOf(req), req.params.id, req.params.entryId, 'rejected', req.body)));
  return router;
}

/** /violations — vi phạm. /me cho chính mình (clock.own); còn lại violation.read / violation.manage. */
export function createViolationRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canManage = requirePermission(P.VIOLATION_MANAGE);
  router.get('/me', requirePermission(P.ATTENDANCE_CLOCK_OWN), ok('VIOLATIONS_ME', 'Own violations retrieved.',
    (req) => service.myViolations(actorOf(req), req.query)));
  router.get('/', requirePermission(P.VIOLATION_READ), ok('VIOLATIONS_RETRIEVED', 'Violations retrieved.', (req) => service.listViolations(req.query)));
  router.post('/', canManage, ok('VIOLATION_CREATED', 'Violation created.', (req) => service.createViolation(actorOf(req), req.body), 201));
  router.patch('/:id', canManage, ok('VIOLATION_UPDATED', 'Violation updated.', (req) => service.updateViolation(actorOf(req), req.params.id, req.body)));
  router.delete('/:id', canManage, ok('VIOLATION_DELETED', 'Violation deleted.', (req) => service.deleteViolation(actorOf(req), req.params.id)));
  return router;
}
