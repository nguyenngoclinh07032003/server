import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { createSalaryConfigService } from '../../../src/modules/salaries/salary-config.service.js';
import { createSalaryConfigRoutes } from '../../../src/modules/salaries/salary-config.routes.js';
import { errorHandler } from '../../../src/shared/middlewares/error-handler.js';
import { PERMISSIONS } from '../../../src/shared/constants/permissions.js';

/*
 * Cấu hình lương (/salaries/config), hợp đồng theo frontend/src/pages/salaries:
 *  - Chính sách theo chức vụ + ghi đè riêng từng nhân viên, mỗi dòng có ngày hiệu lực.
 *  - Giá trị đang áp dụng: ghi đè riêng -> chính sách chức vụ -> kỳ công (thưởng chuyên cần) -> không có.
 *  - Chỉ nhân viên phải chấm công (MANAGER, OFFICE_STAFF, TECHNICIAN) mới có cấu hình lương.
 */
const TABLE_ID = { shiftRates: 'rate_id', allowances: 'allowance_id', attendanceBonuses: 'bonus_id' };
const uniqueError = () => Object.assign(new Error('duplicate'), { parent: { code: '23505' } });
const byDateDesc = (a, b) => b.effective_ymd.localeCompare(a.effective_ymd) || Number(b.id) - Number(a.id);

function setup() {
  const employees = [
    { user_id: '10', username: 'vp', full_name: 'Văn phòng', role_code: 'OFFICE_STAFF', account_status: 'ACTIVE', position_id: '4', position_name: 'CSKH' },
    { user_id: '20', username: 'tho', full_name: 'Thợ', role_code: 'TECHNICIAN', account_status: 'ACTIVE', position_id: '1', position_name: 'Điện lạnh' },
    { user_id: '21', username: 'tho2', full_name: 'Thợ nghỉ', role_code: 'TECHNICIAN', account_status: 'LOCKED', position_id: null, position_name: null },
  ];
  const positions = [{ position_id: '1', name: 'Điện lạnh', role_code: 'TECHNICIAN' }, { position_id: '4', name: 'CSKH', role_code: 'OFFICE_STAFF' }];
  const items = { shiftRates: [], allowances: [], attendanceBonuses: [] };
  const policies = [];
  let period = null;
  let nextId = 1;
  const emp = (id) => employees.find((e) => e.user_id === String(id));
  const decorate = (row) => ({ ...emp(row.user_id), ...row, created_at: new Date('2026-11-20T00:00:00Z') });
  const ymd = (row) => ({ ...row, effective_ymd: row.effective_date });
  const checkUnique = (list, row, keys, selfId) => {
    if (list.some((x) => x.id !== selfId && keys.every((k) => String(x[k]) === String(row[k])))) throw uniqueError();
  };
  const uniqueKeys = { shiftRates: ['user_id', 'day_type', 'effective_date'], allowances: ['user_id', 'effective_date'], attendanceBonuses: ['user_id', 'effective_date'] };

  const repo = {
    listEmployees: async ({ includeInactive }) => employees.filter((e) => includeInactive || e.account_status === 'ACTIVE'),
    findEmployee: async (id) => emp(id) ?? null,
    listUserItems: async (res, { userId } = {}) => items[res].filter((r) => !userId || r.user_id === String(userId)).map(ymd).map(decorate).sort(byDateDesc),
    findUserItem: async (res, id) => { const r = items[res].find((x) => x.id === String(id)); return r ? decorate(ymd(r)) : null; },
    insertUserItem: async (res, fields) => {
      const row = { ...fields, user_id: String(fields.user_id), id: String(nextId++) };
      row[TABLE_ID[res]] = row.id;
      checkUnique(items[res], row, uniqueKeys[res]);
      items[res].push(row);
      return row.id;
    },
    updateUserItem: async (res, id, fields) => {
      const row = items[res].find((x) => x.id === String(id));
      const next = { ...row, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) };
      checkUnique(items[res], next, uniqueKeys[res], row.id);
      Object.assign(row, next);
    },
    deleteUserItem: async (res, id) => { items[res] = items[res].filter((x) => x.id !== String(id)); },
    listPositions: async () => positions,
    findPosition: async (id) => positions.find((p) => p.position_id === String(id)) ?? null,
    listPolicies: async ({ positionId } = {}) => policies.filter((p) => !positionId || p.position_id === String(positionId)).map(ymd).sort(byDateDesc),
    findPolicy: async (id) => { const p = policies.find((x) => x.id === String(id)); return p ? ymd(p) : null; },
    insertPolicy: async (fields) => {
      const row = { ...fields, position_id: String(fields.position_id), id: String(nextId++), created_at: new Date() };
      row.policy_id = row.id;
      checkUnique(policies, row, ['position_id', 'effective_date']);
      policies.push(row);
      return row.id;
    },
    updatePolicy: async (id, fields) => Object.assign(policies.find((x) => x.id === String(id)),
      Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))),
    deletePolicy: async (id) => { policies.splice(policies.findIndex((x) => x.id === String(id)), 1); },
    findPeriodOn: async () => period,
  };
  const service = createSalaryConfigService({
    transaction: async (work) => work({}),
    repository: () => repo,
    now: () => new Date('2026-11-20T03:00:00Z'), // 20/11 giờ VN
  });
  return { service, items, setPeriod: (p) => { period = p; } };
}

test('ghi đè riêng: đơn giá ca đang áp dụng theo ngày hiệu lực, trả tiền dạng chuỗi', async () => {
  const { service } = setup();
  await service.createShiftRate('1', { userId: 20, ratePerCa: 200000, dayType: 'weekday', effectiveDate: '2026-11-01' });
  await service.createShiftRate('1', { userId: 20, ratePerCa: 250000, dayType: 'weekday', effectiveDate: '2026-12-01' });
  const rows = await service.shiftRatesCurrent({});
  const tho = rows.find((r) => r.user.id === 20);
  assert.equal(tho.weekday.ratePerCa, '200000.00'); // dòng 01/12 chưa hiệu lực ngày 20/11
  assert.equal(tho.sunday, null);
  assert.deepEqual(tho.effective, { weekday: 200000, sunday: null, source: 'USER' });
  // includeInactive=false (mặc định) bỏ tài khoản bị khóa.
  assert.deepEqual(rows.map((r) => r.user.id), [10, 20]);
  assert.equal((await service.shiftRatesCurrent({ includeInactive: 'true' })).length, 3);
  // asOf sau 01/12 thì dòng mới có hiệu lực.
  const later = await service.shiftRatesCurrent({ asOf: '2026-12-05' });
  assert.equal(later.find((r) => r.user.id === 20).weekday.ratePerCa, '250000.00');
});

test('thứ tự áp dụng: ghi đè riêng > chính sách chức vụ > kỳ công > không có', async () => {
  const { service, setPeriod } = setup();
  await service.createPositionPolicy('1', { positionId: 1, weekdayRate: 180000, sundayRate: 270000, allowance: 500000, attendanceBonus: null, effectiveDate: '2026-11-01' });
  await service.createAllowance('1', { userId: 10, amount: 300000, effectiveDate: '2026-11-10' });
  setPeriod({ period_id: '5', bonus_amount: '600000.00' });

  const rates = await service.shiftRatesCurrent({});
  assert.deepEqual(rates.find((r) => r.user.id === 20).effective, { weekday: 180000, sunday: 270000, source: 'POSITION' });
  assert.deepEqual(rates.find((r) => r.user.id === 10).effective, { weekday: null, sunday: null, source: 'NONE' });

  const allowances = await service.allowancesCurrent({});
  assert.deepEqual(allowances.find((r) => r.user.id === 10).effective, { value: 300000, source: 'USER' });
  assert.equal(allowances.find((r) => r.user.id === 10).historyCount, 1);
  assert.deepEqual(allowances.find((r) => r.user.id === 20).effective, { value: 500000, source: 'POSITION' });

  // Chính sách chức vụ để trống thưởng chuyên cần -> lấy theo kỳ công.
  const bonuses = await service.attendanceBonusesCurrent({});
  assert.deepEqual(bonuses.find((r) => r.user.id === 20).effective, { value: 600000, source: 'PERIOD' });
  await service.createAttendanceBonus('1', { userId: 20, bonusAmount: 0, effectiveDate: '2026-11-15' });
  const after = (await service.attendanceBonusesCurrent({})).find((r) => r.user.id === 20);
  assert.equal(after.current, '0.00'); // 0đ là ghi đè hợp lệ (không thưởng), khác "không có"
  assert.deepEqual(after.effective, { value: 0, source: 'USER' });
});

test('thêm / sửa / xóa: trùng ngày hiệu lực -> 409, sai người hoặc dòng -> 404, input sai -> 400', async () => {
  const { service, items } = setup();
  const created = await service.createAllowance('1', { userId: 10, amount: 300000, effectiveDate: '2026-11-10', note: 'Trách nhiệm' });
  assert.equal(created.amount, '300000.00');
  assert.equal(created.createdBy.id, 1);
  await assert.rejects(service.createAllowance('1', { userId: 10, amount: 1, effectiveDate: '2026-11-10' }), { status: 409, code: 'ALLOWANCE_EXISTS' });
  // ADMIN / khách / người không tồn tại không có cấu hình lương.
  await assert.rejects(service.createAllowance('1', { userId: 99, amount: 1, effectiveDate: '2026-11-10' }), { status: 404, code: 'EMPLOYEE_NOT_FOUND' });
  await assert.rejects(service.createAllowance('1', { userId: 10, amount: -1, effectiveDate: '2026-11-10' }), { status: 400 });
  await assert.rejects(service.createShiftRate('1', { userId: 10, ratePerCa: 1, dayType: 'holiday', effectiveDate: '2026-11-10' }), { status: 400 });
  await assert.rejects(service.createAllowance('1', { userId: 10, amount: 1, effectiveDate: '2026-11-10', role: 'x' }), { status: 400 });

  const updated = await service.updateAllowance('1', created.id, { amount: 350000.5, note: null });
  assert.equal(updated.amount, '350000.50');
  assert.equal(updated.note, null);
  await assert.rejects(service.updateAllowance('1', created.id, {}), { status: 400 });
  await assert.rejects(service.updateAllowance('1', 999, { amount: 1 }), { status: 404, code: 'ALLOWANCE_NOT_FOUND' });

  assert.equal((await service.listAllowances({ userId: '10' })).length, 1);
  await service.deleteAllowance(created.id);
  assert.equal(items.allowances.length, 0);
  await assert.rejects(service.deleteAllowance(created.id), { status: 404 });
});

test('chính sách chức vụ: current theo ngày, lịch sử theo chức vụ, chức vụ không tồn tại -> 404', async () => {
  const { service } = setup();
  const p = await service.createPositionPolicy('1', { positionId: 1, weekdayRate: 180000, sundayRate: 270000, allowance: 0, attendanceBonus: 400000, effectiveDate: '2026-11-01' });
  assert.deepEqual([p.weekdayRate, p.attendanceBonus, p.positionId], [180000, 400000, 1]);
  await assert.rejects(service.createPositionPolicy('1', { positionId: 1, weekdayRate: 1, sundayRate: 1, allowance: 0, effectiveDate: '2026-11-01' }),
    { status: 409, code: 'POSITION_POLICY_EXISTS' });
  await assert.rejects(service.createPositionPolicy('1', { positionId: 77, weekdayRate: 1, sundayRate: 1, allowance: 0, effectiveDate: '2026-11-01' }),
    { status: 404, code: 'POSITION_NOT_FOUND' });

  const current = await service.positionPoliciesCurrent({});
  assert.deepEqual(current.map((r) => [r.position.id, r.position.roleCode, r.policy?.id ?? null]), [[1, 'TECHNICIAN', p.id], [4, 'OFFICE_STAFF', null]]);
  assert.equal((await service.positionPoliciesCurrent({ asOf: '2026-10-31' }))[0].policy, null);

  const changed = await service.updatePositionPolicy('1', p.id, { attendanceBonus: null });
  assert.equal(changed.attendanceBonus, null);
  assert.equal((await service.listPositionPolicies({ positionId: '1' })).length, 1);
  await assert.rejects(service.listPositionPolicies({}), { status: 400 });
  await service.deletePositionPolicy(p.id);
  assert.equal((await service.listPositionPolicies({ positionId: '1' })).length, 0);
});

test('route: xem cần salary.config.read, sửa cần salary.config.manage; trả lớp bọc success', async (t) => {
  const { service } = setup();
  const grants = { r: [PERMISSIONS.SALARY_CONFIG_READ], m: [PERMISSIONS.SALARY_CONFIG_READ, PERMISSIONS.SALARY_CONFIG_MANAGE], n: [] };
  const sessionService = {
    authenticate: async (token) => ({ user_id: '1', role: { role_code: 'X' }, token: token[0] }),
    permissionsFor: async (account) => grants[account.token],
  };
  const app = express();
  app.use(express.json());
  app.use('/salaries/config', createSalaryConfigRoutes(service, sessionService));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/salaries/config`;
  const call = (method, path, token, body) => fetch(base + path, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token.repeat(64)}` } : {}), 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const body = { userId: 20, ratePerCa: 200000, dayType: 'sunday', effectiveDate: '2026-11-01' };

  assert.equal((await call('GET', '/shift-rates/current')).status, 401);
  assert.equal((await call('GET', '/shift-rates/current', 'n')).status, 403);
  const list = await call('GET', '/shift-rates/current?includeInactive=false', 'r');
  assert.equal(list.status, 200);
  const json = await list.json();
  assert.equal(json.success, true);
  assert.ok(Array.isArray(json.data));
  assert.equal((await call('POST', '/shift-rates', 'r', body)).status, 403);
  const created = await call('POST', '/shift-rates', 'm', body);
  assert.equal(created.status, 201);
  const id = (await created.json()).data.id;
  assert.equal((await call('PATCH', `/shift-rates/${id}`, 'm', { ratePerCa: 210000 })).status, 200);
  assert.equal((await call('GET', '/shift-rates?userId=20', 'r')).status, 200);
  assert.equal((await call('DELETE', `/shift-rates/${id}`, 'm')).status, 200);
  assert.equal((await call('GET', '/position-policies/current', 'r')).status, 200);
  assert.equal((await call('GET', '/attendance-bonuses/current', 'r')).status, 200);
  assert.equal((await call('GET', '/allowances/current?asOf=20-11-2026', 'r')).status, 400);
});
