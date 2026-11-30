import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { ok } from '../../shared/utils/response.js';

// Hợp đồng: docs/PROMPT_FE_CHAM_CONG_LUONG_V2.md mục 5. Người thao tác lấy từ phiên đăng nhập, không từ body.
// actorOf: rút gọn thông tin người gọi API (userId, roleCode, tập permissions) từ req.auth để truyền xuống service kiểm tra phạm vi.
const actorOf = (req) => ({
  userId: String(req.auth.account.user_id),
  roleCode: req.auth.account.role?.role_code,
  permissions: req.auth.permissions ?? new Set(),
});
// P: viết tắt cho PERMISSIONS để các dòng requirePermission ngắn gọn, dễ đọc.
const P = PERMISSIONS;

/** /shifts — danh mục ca văn phòng. Xem: cấu hình ca hoặc xem bảng công; sửa: cấu hình ca. */
export function createShiftRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requireAnyPermission(P.ATTENDANCE_CONFIG_MANAGE, P.ATTENDANCE_READ_ALL);
  const canManage = requirePermission(P.ATTENDANCE_CONFIG_MANAGE);
  router.get('/', canRead, ok('SHIFTS_RETRIEVED', 'Đã lấy danh sách ca.', () => service.list()));
  router.get('/:id', canRead, ok('SHIFT_RETRIEVED', 'Đã lấy ca.', (req) => service.get(req.params.id)));
  router.post('/', canManage, ok('SHIFT_CREATED', 'Đã tạo ca.', (req) => service.create(actorOf(req).userId, req.body), 201));
  router.patch('/:id', canManage, ok('SHIFT_UPDATED', 'Đã cập nhật ca.', (req) => service.update(actorOf(req).userId, req.params.id, req.body)));
  router.delete('/:id', canManage, ok('SHIFT_DELETED', 'Đã xóa ca.', async (req) => { await service.remove(req.params.id); return null; }));
  return router;
}

/** /attendance/periods — kỳ công (mount TRƯỚC /attendance để không bị /:id bắt nhầm). */
export function createAttendancePeriodRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requirePermission(P.SALARY_CONFIG_READ);
  const canManage = requirePermission(P.SALARY_CONFIG_MANAGE);
  router.get('/', canRead, ok('PERIODS_RETRIEVED', 'Đã lấy danh sách kỳ công.', (req) => service.listPeriods(req.query)));
  router.get('/:id', canRead, ok('PERIOD_RETRIEVED', 'Đã lấy kỳ công.', (req) => service.getPeriod(req.params.id)));
  router.post('/', canManage, ok('PERIOD_CREATED', 'Đã tạo kỳ công.', (req) => service.createPeriod(actorOf(req).userId, req.body), 201));
  router.patch('/:id', canManage, ok('PERIOD_UPDATED', 'Đã cập nhật kỳ công.', (req) => service.updatePeriod(actorOf(req).userId, req.params.id, req.body)));
  router.delete('/:id', canManage, ok('PERIOD_DELETED', 'Đã xóa kỳ công.', (req) => service.deletePeriod(req.params.id)));
  return router;
}

/** /attendance — vào ca, lưới chấm công, ghi nhận hộ, duyệt. Đường dẫn cố định khai báo trước /:id. */
// leaves: service lịch ca NVVP (leaves.service.js) cho /me/schedule và /schedule.
export function createAttendanceRoutes(service, sessionService, leaves = null) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canClock = requirePermission(P.ATTENDANCE_CLOCK_OWN);
  const canReadAll = requirePermission(P.ATTENDANCE_READ_ALL);
  const canManage = requirePermission(P.ATTENDANCE_MANAGE);
  const canReview = requirePermission(P.ATTENDANCE_REVIEW);

  // Ca mình được chọn để vào ca / ca có thể ghi hộ cho một người (văn phòng).
  router.get('/me/shift-options', canClock, ok('SHIFT_OPTIONS', 'Đã lấy danh sách ca có thể chọn.', (req) => service.myShiftOptions(actorOf(req))));
  router.get('/shift-options', canManage, ok('SHIFT_OPTIONS', 'Đã lấy danh sách ca có thể chọn.', (req) => service.shiftOptionsFor(actorOf(req), req.query)));
  // Tự vào ca (GPS) và xem bảng công của chính mình.
  router.post('/check-in', canClock, ok('CHECKED_IN', 'Đã check-in.', (req) => service.checkIn(actorOf(req), req.body), 201));
  router.get('/me', canClock, ok('ATTENDANCE_ME', 'Đã lấy bảng chấm công của bạn.', (req) => service.myGrid(actorOf(req), req.query)));
  // Lịch ca NVVP theo tháng (ca S / C, Thứ 2 – Thứ 7, nghỉ Chủ nhật + ngày lễ, trạng thái nghỉ phép).
  if (leaves) {
    router.get('/me/schedule', canClock, ok('SCHEDULE_RETRIEVED', 'Đã lấy lịch ca của bạn.', (req) => leaves.mySchedule(actorOf(req), req.query)));
    router.get('/schedule', canReadAll, ok('SCHEDULE_RETRIEVED', 'Đã lấy lịch ca.', (req) => leaves.scheduleFor(actorOf(req), req.query)));
  }
  // Danh sách chờ duyệt, lưới công cả công ty, ghi nhận hộ, sửa ngày, xóa ca.
  router.get('/pending', canReview, ok('ATTENDANCE_PENDING', 'Đã lấy danh sách ca chờ duyệt.', (req) => service.pending(req.query)));
  router.get('/', canReadAll, ok('ATTENDANCE_GRID', 'Đã lấy bảng chấm công.', (req) => service.companyGrid(req.query)));
  router.post('/', canManage, ok('ATTENDANCE_RECORDED', 'Đã ghi nhận ca.', (req) => service.record(actorOf(req), req.body), 201));
  router.patch('/:id', canManage, ok('ATTENDANCE_DAY_UPDATED', 'Đã cập nhật ngày công.', (req) => service.updateDay(actorOf(req), req.params.id, req.body)));
  router.delete('/:id/shifts/:entryId', canManage, ok('ATTENDANCE_SHIFT_REMOVED', 'Đã xóa ca.',
    (req) => service.deleteEntry(actorOf(req), req.params.id, req.params.entryId)));
  // Duyệt / từ chối một ca đã chấm.
  router.post('/:id/shifts/:entryId/approve', canReview, ok('ATTENDANCE_SHIFT_APPROVED', 'Đã duyệt ca.',
    (req) => service.review(actorOf(req), req.params.id, req.params.entryId, 'approved')));
  router.post('/:id/shifts/:entryId/reject', canReview, ok('ATTENDANCE_SHIFT_REJECTED', 'Đã từ chối ca.',
    (req) => service.review(actorOf(req), req.params.id, req.params.entryId, 'rejected', req.body)));
  return router;
}

/** /violations — vi phạm. /me cho chính mình (clock.own); còn lại violation.read / violation.manage. */
export function createViolationRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canManage = requirePermission(P.VIOLATION_MANAGE);
  router.get('/me', requirePermission(P.ATTENDANCE_CLOCK_OWN), ok('VIOLATIONS_ME', 'Đã lấy danh sách vi phạm của bạn.',
    (req) => service.myViolations(actorOf(req), req.query)));
  router.get('/', requirePermission(P.VIOLATION_READ), ok('VIOLATIONS_RETRIEVED', 'Đã lấy danh sách vi phạm.', (req) => service.listViolations(req.query)));
  router.post('/', canManage, ok('VIOLATION_CREATED', 'Đã ghi nhận vi phạm.', (req) => service.createViolation(actorOf(req), req.body), 201));
  router.patch('/:id', canManage, ok('VIOLATION_UPDATED', 'Đã cập nhật vi phạm.', (req) => service.updateViolation(actorOf(req), req.params.id, req.body)));
  router.delete('/:id', canManage, ok('VIOLATION_DELETED', 'Đã xóa vi phạm.', (req) => service.deleteViolation(actorOf(req), req.params.id)));
  return router;
}
