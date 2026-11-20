import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { createDispatchOps } from '../src/modules/dispatch/dispatch.service.js';
import { createSystemSettingsService, isAutoAssignEnabled } from '../src/modules/system-settings/system-settings.service.js';
import { createDispatchSettingsRoutes } from '../src/modules/system-settings/system-settings.routes.js';
import { recordingNotifier, noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { errorHandler, notFound } from '../src/shared/middlewares/error-handler.js';

/*
 * Đặc tả nhóm chốt 19/11/2026: công tắc "tự động bắn đơn" lưu ở bảng system_setting.
 *  - Chưa có cấu hình = BẬT (hành vi cũ).
 *  - TẮT: đơn CHỜ VĂN PHÒNG GÁN TAY - không gán thợ, không mở cho thợ tự nhận; báo người điều phối.
 *  - Văn phòng xem được chế độ; chỉ người có request.manage bật / tắt.
 */
const candidate = (id) => ({
  user_id: id, full_name: `Thợ ${id}`, employee_code: `T${id}`, accepting: true, specialty_ok: true, active_jobs: 0,
  time_conflict: false, declined: false, rating_avg: null, last_assigned_at: null, preferred: false,
  request_lat: null, request_lng: null, tech_lat: null, tech_lng: null,
});

function dispatchRepo() {
  const calls = { assignments: [], opened: [] };
  return {
    calls,
    async findRequest() { return { request_id: '9', request_code: 'REQ-9', request_status: 'RECEIVED' }; },
    async candidateRows() { return [candidate(1)]; },
    async lockTechnician() {},
    async countActiveJobs() { return 0; },
    async createAssignment(a) { calls.assignments.push(a); return 77; },
    async openToMarket(id) { calls.opened.push(id); },
    async dispatcherIds() { return [4, 3]; },
  };
}
const settingsRepo = (value) => ({
  rows: value === undefined ? {} : { 'dispatch.auto_assign_enabled': { setting_value: value, updated_by: '4', updated_at: new Date('2026-11-19T10:00:00Z') } },
  async get(key) { return this.rows[key] ?? null; },
  async set(key, v, by) { this.rows[key] = { setting_value: v, updated_by: String(by), updated_at: new Date('2026-11-19T11:00:00Z') }; return this.rows[key]; },
});
const notify = (sent) => ({
  async users(ids, n) { sent.push([ids.map(String).sort().join(','), n.type]); },
  async requestCustomer(id, n) { sent.push(['customer', n.type]); },
});

test('chưa có cấu hình hoặc true -> vẫn tự gán thợ như cũ', async () => {
  for (const value of [undefined, true]) {
    const repo = dispatchRepo();
    const result = await createDispatchOps({ repo, notify: notify([]), settings: settingsRepo(value) }).autoAssign('9', { actorId: '57' });
    assert.equal(result.assigned, true, String(value));
    assert.equal(repo.calls.assignments.length, 1);
  }
  assert.equal(await isAutoAssignEnabled(settingsRepo(undefined)), true);
});

test('TẮT -> không gán, không mở cho thợ tự nhận, báo người điều phối chờ phân công', async () => {
  const sent = [];
  const repo = dispatchRepo();
  const result = await createDispatchOps({ repo, notify: notify(sent), settings: settingsRepo(false) }).autoAssign('9', { actorId: '57' });
  assert.deepEqual(result, { assigned: false, opened_to_market: false, auto_assign_disabled: true });
  assert.deepEqual(repo.calls.assignments, []);
  assert.deepEqual(repo.calls.opened, [], 'không mở chợ việc: thợ không tự nhận được');
  assert.deepEqual(sent, [['3,4', 'REQUEST_NEEDS_DISPATCH']]);
});

test('service: đọc mặc định BẬT; đổi cờ ghi người đổi; body sai -> 400', async () => {
  const repo = settingsRepo(undefined);
  const notifier = recordingNotifier();
  const service = createSystemSettingsService({ transaction: (work) => work({}), repository: () => repo, notifier });
  assert.deepEqual(await service.getDispatchSettings(), { auto_assign_enabled: true, updated_by: null, updated_at: null });
  const off = await service.updateDispatchSettings('4', { auto_assign_enabled: false });
  assert.deepEqual(off, { auto_assign_enabled: false, updated_by: 4, updated_at: '2026-11-19T11:00:00.000Z' });
  // Đổi thật -> báo văn phòng (request.manage) trừ người đổi; lưu lại cùng giá trị -> không báo.
  assert.deepEqual(notifier.sent.map((n) => [n.type, n.permission, n.except]), [['AUTO_DISPATCH_TOGGLED', 'request.manage', '4']]);
  await service.updateDispatchSettings('4', { auto_assign_enabled: false });
  assert.equal(notifier.sent.length, 1);
  for (const body of [{}, { auto_assign_enabled: 'false' }, { auto_assign_enabled: false, extra: 1 }]) {
    await assert.rejects(service.updateDispatchSettings('4', body), { code: 'VALIDATION_ERROR' }, JSON.stringify(body));
  }
});

test('route: văn phòng xem được; chỉ request.manage đổi được; thợ không xem được', async () => {
  const roles = { a: 'MANAGER', b: 'OFFICE_STAFF', c: 'TECHNICIAN' };
  const sessionService = { authenticate: async (token) => ({ user_id: token.charCodeAt(0), role: { role_code: roles[token[0]] } }) };
  const repo = settingsRepo(true);
  const service = createSystemSettingsService({ transaction: (work) => work({}), repository: () => repo, notifier: noopNotifier });
  const app = express();
  app.use(express.json());
  app.use('/s', createDispatchSettingsRoutes(service, sessionService));
  app.use(notFound); app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const call = (who, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/s`, {
    method, headers: { Authorization: `Bearer ${who}${'0'.repeat(63)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  try {
    assert.equal((await call('b')).status, 200, 'OFFICE_STAFF xem chế độ');
    assert.equal((await call('c')).status, 403, 'thợ không xem');
    assert.equal((await call('b', 'PUT', { auto_assign_enabled: false })).status, 403, 'OFFICE_STAFF không đổi');
    assert.equal(repo.rows['dispatch.auto_assign_enabled'].setting_value, true);
    const changed = await call('a', 'PUT', { auto_assign_enabled: false });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.data.auto_assign_enabled, false);
  } finally {
    server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
  }
});
