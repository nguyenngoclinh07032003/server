// Danh mục ca văn phòng (/shifts), kỳ công (/attendance/periods), sửa / xóa vi phạm (/violations): không cần DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '../../../src/shared/utils/app-error.js';
import { createWorkShiftsService } from '../../../src/modules/attendance/work-shifts.service.js';
import { createPeriodsViolationsService } from '../../../src/modules/attendance/periods-violations.service.js';

const transaction = (work) => work({ id: 'tx' });
// Lỗi PostgreSQL giả như Sequelize ném: 23505 = trùng UNIQUE, 23503 = vướng khóa ngoại.
const pgError = (code) => Object.assign(new Error('db error'), { parent: { code } });

// Repository ca giả: một ca 07:30–11:30, ghi lại các lần gọi.
function shiftRepo(overrides = {}) {
  const calls = [];
  const shift = { shift_id: '3', shift_code: 'S', shift_name: 'Sáng', start_hhmm: '07:30', end_hhmm: '11:30', sort_order: 1, is_active: true, attendance_count: 0 };
  const repo = {
    calls,
    async nextSortOrder() { return 7; },
    async insertShift(fields) { calls.push(['insert', fields]); return '9'; },
    async findShift(id) { return id === '9' ? { ...shift, shift_id: '9', shift_code: 'S2', sort_order: 7 } : { ...shift, shift_id: id }; },
    async updateShift(id, fields) { calls.push(['update', id, fields]); },
    async deleteShift(id) { calls.push(['delete', id]); },
    ...overrides,
  };
  return repo;
}
const shifts = (repo) => createWorkShiftsService({ transaction, repository: () => repo });

test('Danh mục ca: tạo ca viết hoa mã, không gửi sortOrder thì xếp cuối; giờ trùng -> 400; trùng mã -> 409', async () => {
  const repo = shiftRepo();
  const created = await shifts(repo).create(1, { code: ' s2 ', name: 'Sáng 2', startTime: '07:30', endTime: '11:30' });
  assert.equal(repo.calls[0][1].shift_code, 'S2');
  assert.equal(repo.calls[0][1].sort_order, 7, 'xếp cuối danh mục');
  assert.equal(repo.calls[0][1].is_active, true);
  assert.equal(repo.calls[0][1].created_by, 1);
  assert.equal(created.code, 'S2');
  assert.equal(created.durationMinutes, 240);

  await shifts(repo).create(1, { code: 'S3', name: 'Sáng 3', startTime: '07:30', endTime: '11:30', sortOrder: 0 });
  assert.equal(repo.calls[1][1].sort_order, 0, 'sortOrder = 0 vẫn được giữ');

  await assert.rejects(shifts(repo).create(1, { code: 'S4', name: 'Lỗi', startTime: '08:00', endTime: '08:00' }),
    { status: 400, code: 'VALIDATION_ERROR', details: [{ field: 'endTime', message: 'endTime must differ from startTime.' }] });

  const dup = shiftRepo({ async insertShift() { throw pgError('23505'); } });
  await assert.rejects(shifts(dup).create(1, { code: 'S', name: 'Sáng', startTime: '07:30', endTime: '11:30' }),
    { status: 409, code: 'SHIFT_CODE_EXISTS', details: [{ field: 'code', message: 'Shift code already exists.' }] });
});

test('Danh mục ca: sửa một phần ghép giờ cũ; ghép ra giờ trùng -> 400 không ghi; trùng mã -> 409', async () => {
  const repo = shiftRepo();
  await assert.rejects(shifts(repo).update(1, '3', { endTime: '07:30' }),
    { status: 400, code: 'VALIDATION_ERROR', details: [{ field: 'endTime', message: 'endTime must differ from startTime.' }] });
  assert.equal(repo.calls.length, 0, 'không ghi khi giờ không hợp lệ');

  await shifts(repo).update(2, '3', { name: 'Ca sáng' });
  const [, id, fields] = repo.calls[0];
  assert.equal(id, '3');
  assert.equal(fields.shift_name, 'Ca sáng');
  assert.equal(fields.start_time, undefined, 'cột không gửi thì không đổi');
  assert.equal(fields.updated_by, 2);

  const dup = shiftRepo({ async updateShift() { throw pgError('23505'); } });
  await assert.rejects(shifts(dup).update(1, '3', { code: 'C' }), { status: 409, code: 'SHIFT_CODE_EXISTS' });
});

test('Danh mục ca: ca đã có lượt chấm -> 422 SHIFT_IN_USE (kể cả lượt chấm ghi song song); ca trống thì xóa', async () => {
  const used = shiftRepo({ async findShift(id) { return { shift_id: id, attendance_count: 2 }; } });
  await assert.rejects(shifts(used).remove('3'), { status: 422, code: 'SHIFT_IN_USE' });
  assert.equal(used.calls.length, 0, 'không xóa');

  const raced = shiftRepo({ async deleteShift() { throw pgError('23503'); } });
  await assert.rejects(shifts(raced).remove('3'), { status: 422, code: 'SHIFT_IN_USE' });

  const repo = shiftRepo();
  await shifts(repo).remove('3');
  assert.deepEqual(repo.calls, [['delete', '3']]);
});

// Repository kỳ công / vi phạm giả: kỳ 4 = tháng 12/2026, ghi lại các lần gọi.
function periodRepo(overrides = {}) {
  const calls = [];
  const period = {
    period_id: '4', pay_month: 12, pay_year: 2026, period_start: '2026-12-01', period_end: '2026-12-31',
    min_shifts_for_bonus: 20, bonus_amount: '500000', max_errors_for_allowance: 2, count_sunday_in_bonus: true, note: null,
  };
  return {
    calls,
    async lockPeriods() { calls.push(['lock']); },
    async overlappingPeriod(start, end, exceptId) { calls.push(['overlap', start, end, exceptId]); return null; },
    async insertPeriod(fields) { calls.push(['insert', fields]); return '4'; },
    async findPeriod() { return period; },
    async updatePeriod(id, fields) { calls.push(['update', id, fields]); },
    async findViolation() { return { violation_id: '8', role_code: 'OFFICE_STAFF' }; },
    async updateViolation(id, fields) { calls.push(['updateViolation', id, fields]); },
    async deleteViolation(id) { calls.push(['deleteViolation', id]); },
    async listViolations() { return []; },
    ...overrides,
  };
}
// Phạm vi giả: chỉ được quản lý OFFICE_STAFF / TECHNICIAN.
const accountScope = {
  scopes: [],
  async assertCanManage(actor, roleCodes, message) {
    this.scopes.push(roleCodes);
    if (roleCodes.includes('MANAGER')) throw new AppError(403, 'FORBIDDEN_SCOPE', message);
  },
};
const periods = (repo) => createPeriodsViolationsService({ transaction, repository: () => repo, accountScope, notifier: () => ({ async users() {} }) });
const newPeriod = { payMonth: 12, payYear: 2026, periodStart: '2026-12-01', periodEnd: '2026-12-31', minShiftsForBonus: 20, bonusAmount: 500000, maxErrorsForAllowance: 2 };

test('Kỳ công: khóa bảng rồi mới kiểm tra chồng ngày; chồng -> 409 PERIOD_OVERLAP; trùng tháng -> 409 PERIOD_EXISTS', async () => {
  const repo = periodRepo();
  const created = await periods(repo).createPeriod(1, newPeriod);
  assert.deepEqual(repo.calls.map((c) => c[0]), ['lock', 'overlap', 'insert']);
  assert.equal(repo.calls[2][1].count_sunday_in_bonus, true, 'mặc định tính Chủ nhật');
  assert.equal(repo.calls[2][1].note, null);
  assert.equal(created.bonusAmount, 500000);

  const clash = periodRepo({ async overlappingPeriod() { return { pay_month: 11, pay_year: 2026 }; } });
  await assert.rejects(periods(clash).createPeriod(1, newPeriod), {
    status: 409, code: 'PERIOD_OVERLAP', message: 'The dates overlap period 11/2026.',
    details: [{ field: 'periodStart', message: 'Overlaps period 11/2026.' }],
  });
  assert.ok(!clash.calls.some((c) => c[0] === 'insert'), 'không ghi khi chồng ngày');

  const dup = periodRepo({ async insertPeriod() { throw pgError('23505'); } });
  await assert.rejects(periods(dup).createPeriod(1, newPeriod),
    { status: 409, code: 'PERIOD_EXISTS', message: 'A period for 12/2026 already exists.' });

  await assert.rejects(periods(repo).createPeriod(1, { ...newPeriod, periodEnd: '2027-03-01' }),
    { status: 400, code: 'VALIDATION_ERROR', details: [{ field: 'periodEnd', message: 'A period must be at most 62 days.' }] });
});

test('Kỳ công: sửa ghép ngày mới với ngày cũ, kiểm tra 0–62 ngày và chồng kỳ (trừ chính nó)', async () => {
  const rangeError = { status: 400, code: 'VALIDATION_ERROR', details: [{ field: 'periodEnd', message: 'periodEnd must be 0-62 days after periodStart.' }] };
  const repo = periodRepo();
  await assert.rejects(periods(repo).updatePeriod(1, '4', { periodEnd: '2027-03-15' }), rangeError);
  await assert.rejects(periods(repo).updatePeriod(1, '4', { periodStart: '2027-01-05' }), rangeError, 'bắt đầu sau ngày kết thúc cũ');
  assert.ok(!repo.calls.some((c) => c[0] === 'update'), 'không ghi khi ngày sai');

  await periods(repo).updatePeriod(1, '4', { periodEnd: '2027-01-05' });
  assert.deepEqual(repo.calls.find((c) => c[0] === 'overlap'), ['overlap', '2026-12-01', '2027-01-05', '4']);
  const [, id, fields] = repo.calls.find((c) => c[0] === 'update');
  assert.equal(id, '4');
  assert.equal(fields.period_end, '2027-01-05');
  assert.equal(fields.note, undefined, 'không gửi note thì giữ nguyên');
});

test('Vi phạm: sửa / xóa chỉ trong phạm vi role được quản lý; ngoài phạm vi -> 403 và không ghi', async () => {
  const repo = periodRepo();
  const actor = { userId: '1', roleCode: 'MANAGER' };
  await periods(repo).updateViolation(actor, '8', { fineAmount: 50000, description: 'Đi muộn<script>alert(1)</script>' });
  const [, id, fields] = repo.calls.find((c) => c[0] === 'updateViolation');
  assert.equal(id, '8');
  assert.equal(fields.fine_amount, 50000);
  assert.equal(fields.violation_date, undefined);
  assert.equal(fields.description, 'Đi muộn', 'mô tả được lọc script');
  await periods(repo).deleteViolation(actor, '8');
  assert.deepEqual(repo.calls.at(-1), ['deleteViolation', '8']);
  assert.deepEqual(accountScope.scopes.slice(-2), [['OFFICE_STAFF'], ['OFFICE_STAFF']]);

  const manager = periodRepo({ async findViolation() { return { violation_id: '8', role_code: 'MANAGER' }; } });
  await assert.rejects(periods(manager).updateViolation(actor, '8', { fineAmount: 1 }), { status: 403 });
  await assert.rejects(periods(manager).deleteViolation(actor, '8'), { status: 403 });
  assert.equal(manager.calls.length, 0);
});
