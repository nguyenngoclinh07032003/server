// Chốt hành vi lỗi 400 (id sai trên URL) và 404 của các service chấm công / lương / ngày lễ,
// để chuyển sang base service (shared/base.service.js) mà không đổi mã lỗi, message hay chi tiết lỗi FE đang dựa vào.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkShiftsService } from '../src/modules/attendance/work-shifts.service.js';
import { createPeriodsViolationsService } from '../src/modules/attendance/periods-violations.service.js';
import { createLeavesService } from '../src/modules/attendance/leaves.service.js';
import { createAttendanceService } from '../src/modules/attendance/attendance.service.js';
import { createSalaryConfigService } from '../src/modules/salaries/salary-config.service.js';
import { createHolidaysService } from '../src/modules/holidays/holidays.service.js';
import { createOfficeRequestsService } from '../src/modules/office-requests/office-requests.service.js';
import { createOfficeReviewsService } from '../src/modules/office-reviews/office-reviews.service.js';
import { createServiceCatalogService } from '../src/modules/service-catalog/service-catalog.service.js';

// Repository giả: mọi hàm trả null (không thấy dòng nào), trừ các hàm ghi đè trong overrides.
const fakeRepo = (overrides = {}) => () => new Proxy(overrides, {
  get: (target, key) => (key in target ? target[key] : async () => null),
});
const transaction = (work) => work({ id: 'tx' });
const accountScope = { async assertCanManage() {} };
const actor = { userId: '1', roleCode: 'MANAGER', permissions: new Set() };
const badId = { status: 400, code: 'VALIDATION_ERROR', details: [{ field: 'id', message: 'ID must be a valid positive integer.' }] };

// Lỗi 400 khi id sai: đúng message, trường lỗi 'id'.
const rejects400 = (promise, message) => assert.rejects(promise, { ...badId, message });
const rejects404 = (promise, code, message) => assert.rejects(promise, { status: 404, code, message });

test('Ca văn phòng: id sai -> 400, không thấy ca -> 404 SHIFT_NOT_FOUND', async () => {
  const svc = createWorkShiftsService({ transaction, repository: fakeRepo() });
  await rejects400(svc.get('abc'), 'Invalid shift ID.');
  await rejects400(svc.update(1, '0', { name: 'Sáng' }), 'Invalid shift ID.');
  await rejects400(svc.remove('-1'), 'Invalid shift ID.');
  await rejects404(svc.get('5'), 'SHIFT_NOT_FOUND', 'Shift not found.');
  await rejects404(svc.update(1, '5', { name: 'Sáng' }), 'SHIFT_NOT_FOUND', 'Shift not found.');
  await rejects404(svc.remove('5'), 'SHIFT_NOT_FOUND', 'Shift not found.');
});

test('Kỳ công / vi phạm: id sai -> 400, không thấy -> 404', async () => {
  const svc = createPeriodsViolationsService({ transaction, repository: fakeRepo(), accountScope });
  await rejects400(svc.getPeriod('x'), 'Invalid period ID.');
  await rejects400(svc.updatePeriod(1, 'x', { note: 'a' }), 'Invalid period ID.');
  await rejects400(svc.deletePeriod('x'), 'Invalid period ID.');
  await rejects400(svc.updateViolation(actor, 'x', { fineAmount: 1 }), 'Invalid violation ID.');
  await rejects400(svc.deleteViolation(actor, 'x'), 'Invalid violation ID.');
  await rejects404(svc.getPeriod('5'), 'PERIOD_NOT_FOUND', 'Attendance period not found.');
  await rejects404(svc.updatePeriod(1, '5', { note: 'a' }), 'PERIOD_NOT_FOUND', 'Attendance period not found.');
  await rejects404(svc.deletePeriod('5'), 'PERIOD_NOT_FOUND', 'Attendance period not found.');
  await rejects404(svc.updateViolation(actor, '5', { fineAmount: 1 }), 'VIOLATION_NOT_FOUND', 'Violation not found.');
  await rejects404(svc.deleteViolation(actor, '5'), 'VIOLATION_NOT_FOUND', 'Violation not found.');
});

test('Nghỉ theo ca: id sai -> 400, không thấy -> 404 LEAVE_NOT_FOUND', async () => {
  const svc = createLeavesService({ transaction, repository: fakeRepo(), accountScope });
  await rejects400(svc.cancel(actor, 'x', { reason: 'Đi làm lại' }), 'Invalid leave ID.');
  await rejects404(svc.cancel(actor, '5', { reason: 'Đi làm lại' }), 'LEAVE_NOT_FOUND', 'Leave record not found.');
});

test('Chấm công: id sai -> 400, không thấy ngày / ca -> 404', async () => {
  const office = { lat: 21, lng: 105, radiusM: 200 };
  const noDay = createAttendanceService({ transaction, repository: fakeRepo(), accountScope, office });
  await rejects400(noDay.updateDay(actor, 'x', { note: 'a' }), 'Invalid attendance ID.');
  await assert.rejects(noDay.deleteEntry(actor, '1', 'x'),
    { ...badId, message: 'Invalid ID.', details: [{ field: 'entryId', message: 'ID must be a valid positive integer.' }] });
  await rejects400(noDay.review(actor, 'x', '1', 'approved'), 'Invalid ID.');
  await rejects404(noDay.updateDay(actor, '5', { note: 'a' }), 'ATTENDANCE_NOT_FOUND', 'Attendance day not found.');
  await rejects404(noDay.deleteEntry(actor, '5', '6'), 'ATTENDANCE_NOT_FOUND', 'Attendance day not found.');
  await rejects404(noDay.review(actor, '5', '6', 'approved'), 'ATTENDANCE_NOT_FOUND', 'Attendance day not found.');

  const day = { user_id: '99', role_code: 'OFFICE_STAFF', is_locked: false };
  const noEntry = createAttendanceService({ transaction, repository: fakeRepo({ async findDay() { return day; } }), accountScope, office });
  await rejects404(noEntry.deleteEntry(actor, '5', '6'), 'ATTENDANCE_ENTRY_NOT_FOUND', 'Shift record not found.');
  await rejects404(noEntry.review(actor, '5', '6', 'approved'), 'ATTENDANCE_ENTRY_NOT_FOUND', 'Shift record not found.');
});

test('Cấu hình lương: id sai -> 400, không thấy -> 404 theo từng loại', async () => {
  const svc = createSalaryConfigService({ transaction, repository: fakeRepo() });
  await rejects400(svc.updateShiftRate(1, 'x', { ratePerCa: 1 }), 'Invalid shift rate ID.');
  await rejects400(svc.deleteAllowance('x'), 'Invalid allowance ID.');
  await rejects400(svc.deleteAttendanceBonus('x'), 'Invalid attendance bonus ID.');
  await rejects400(svc.updatePositionPolicy(1, 'x', { weekdayRate: 1 }), 'Invalid position policy ID.');
  await rejects400(svc.deletePositionPolicy('x'), 'Invalid position policy ID.');
  await rejects404(svc.updateShiftRate(1, '5', { ratePerCa: 1 }), 'SHIFT_RATE_NOT_FOUND', 'Shift rate not found.');
  await rejects404(svc.deleteShiftRate('5'), 'SHIFT_RATE_NOT_FOUND', 'Shift rate not found.');
  await rejects404(svc.updateAllowance(1, '5', { amount: 1 }), 'ALLOWANCE_NOT_FOUND', 'Allowance not found.');
  await rejects404(svc.deleteAttendanceBonus('5'), 'ATTENDANCE_BONUS_NOT_FOUND', 'Attendance bonus not found.');
  await rejects404(svc.updatePositionPolicy(1, '5', { weekdayRate: 1 }), 'POSITION_POLICY_NOT_FOUND', 'Position policy not found.');
  await rejects404(svc.deletePositionPolicy('5'), 'POSITION_POLICY_NOT_FOUND', 'Position policy not found.');
});

test('Ngày lễ: xóa ngày không có -> 404 HOLIDAY_NOT_FOUND, thêm trùng -> 409', async () => {
  const svc = createHolidaysService({ transaction, repository: fakeRepo({ async remove() { return 0; }, async insert() { return false; } }) });
  await rejects404(svc.remove('2026-12-25'), 'HOLIDAY_NOT_FOUND', 'Public holiday not found.');
  await assert.rejects(svc.create(1, { date: '2026-12-25', name: 'Giáng sinh' }), { status: 409, code: 'HOLIDAY_EXISTS' });
});

test('Văn phòng xử lý đơn: id sai -> 400, không thấy đơn -> 404', async () => {
  const svc = createOfficeRequestsService({ transaction, repository: fakeRepo(), customerRepository: fakeRepo() });
  const rework = { preferred_time: '2026-12-01T09:00:00+07:00', note: 'Máy vẫn chảy nước' };
  await rejects400(svc.getRequest('x'), 'Invalid request ID.');
  await rejects400(svc.cancelRequest(1, 'x', { reason: 'Khách đổi ý' }), 'Invalid request ID.');
  await rejects400(svc.createRework(1, 'x', rework), 'Invalid request ID.');
  await rejects404(svc.getRequest('5'), 'REQUEST_NOT_FOUND', 'Request not found.');
  await rejects404(svc.cancelRequest(1, '5', { reason: 'Khách đổi ý' }), 'REQUEST_NOT_FOUND', 'Request not found.');
  await rejects404(svc.createRework(1, '5', rework), 'REQUEST_NOT_FOUND', 'Request not found.');
});

test('Văn phòng duyệt: không thấy đơn -> 404 REQUEST_NOT_FOUND', async () => {
  const svc = createOfficeReviewsService({ transaction, repository: fakeRepo() });
  await rejects404(svc.decideAcceptance(1, '5', { decision: 'APPROVED' }), 'REQUEST_NOT_FOUND', 'Request not found.');
  await rejects404(svc.decideWarranty(1, '5', { decision: 'APPROVED' }), 'REQUEST_NOT_FOUND', 'Request not found.');
  await rejects404(svc.decideExtension(1, '5', { decision: 'APPROVED' }), 'REQUEST_NOT_FOUND', 'Request not found.');
});

test('Dịch vụ: không thấy dịch vụ / ảnh -> 404', async () => {
  const none = createServiceCatalogService({ transaction, repository: fakeRepo(), storage: {} });
  await rejects404(none.getServiceDetail('5'), 'SERVICE_NOT_FOUND', 'Service not found.');
  await rejects404(none.updateServiceStatus('5', { is_active: false }), 'SERVICE_NOT_FOUND', 'Service not found.');
  await rejects404(none.updateServiceImage('5', '6', { sort_order: 1 }), 'SERVICE_NOT_FOUND', 'Service not found.');

  const service = { service_id: '5', category_id: '1', is_active: true };
  const noImage = createServiceCatalogService({ transaction, repository: fakeRepo({ async findServiceById() { return service; } }), storage: {} });
  await rejects404(noImage.updateServiceImage('5', '6', { sort_order: 1 }), 'IMAGE_NOT_FOUND', 'Image not found.');
  await rejects404(noImage.deleteServiceImage('5', '6'), 'IMAGE_NOT_FOUND', 'Image not found.');
});

test('Lỗi trùng dữ liệu từ DB (23505) -> 409 đúng mã: tạo role, sửa cấu hình lương theo nhân viên, sửa chính sách chức vụ; lỗi khác giữ nguyên', async () => {
  const unique = () => Object.assign(new Error('duplicate key'), { parent: { code: '23505' } });
  const { createRoleService } = await import('../src/modules/roles/role.service.js');
  let failWith = unique;
  const roles = createRoleService({
    transaction,
    permissionRepository: () => ({}),
    roleRepository: () => ({
      findExistingPermissionIds: async () => [], findPermissionCodesByIds: async () => [],
      insertRole: async () => { throw failWith(); }, replacePermissions: async () => ({ added: 0, removed: 0 }),
    }),
    accessControl: { async invalidateRole() {} },
    notifier: () => ({ async users() {} }),
  });
  const admin = { userId: '1', roleCode: 'ADMIN', permissions: new Set(['role.permission.manage']) };
  await assert.rejects(roles.createRole(admin, { role_code: 'KE_TOAN', role_name: 'Kế toán' }),
    { status: 409, code: 'ROLE_CODE_EXISTS', message: 'Role code already exists.' });
  failWith = () => new Error('db down');
  await assert.rejects(roles.createRole(admin, { role_code: 'KE_TOAN', role_name: 'Kế toán' }), { message: 'db down' });

  const salary = createSalaryConfigService({ transaction, repository: fakeRepo({
    async findUserItem() { return { id: '5' }; }, async updateUserItem() { throw unique(); },
    async findPolicy() { return { id: '6' }; }, async updatePolicy() { throw unique(); },
  }) });
  await assert.rejects(salary.updateShiftRate(1, '5', { ratePerCa: 1 }), {
    status: 409, code: 'SHIFT_RATE_EXISTS', message: 'Shift rate already exists for this effective date.',
    details: [{ field: 'effectiveDate', message: 'Another record already uses this effective date.' }],
  });
  await assert.rejects(salary.updatePositionPolicy(1, '6', { weekdayRate: 1 }), {
    status: 409, code: 'POSITION_POLICY_EXISTS', message: 'Position policy already exists for this effective date.',
    details: [{ field: 'effectiveDate', message: 'Another policy already uses this effective date.' }],
  });
});
