import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { logger } from '../src/shared/utils/logger.js';
import { RequestContextStore } from '../src/shared/context/request-context.js';
import { createActivityLogService } from '../src/modules/activity-logs/activity-log.service.js';
import { createActivityLogRepository } from '../src/modules/activity-logs/activity-log.repository.js';
import { createDashboardService } from '../src/modules/dashboard/dashboard.service.js';

// Redis giả: list mới nhất ở đầu, hỗ trợ đúng các lệnh repository dùng.
function fakeRedis() {
  const lists = new Map();
  const list = (k) => lists.get(k) ?? [];
  const client = {
    lists,
    multi() {
      const ops = [];
      const chain = {
        lPush(k, values) { ops.push(() => lists.set(k, [...[].concat(values).reverse(), ...list(k)])); return chain; },
        lTrim(k, start, stop) { ops.push(() => lists.set(k, list(k).slice(start, stop + 1))); return chain; },
        async exec() { ops.forEach((op) => op()); },
      };
      return chain;
    },
    async lRange(k, start, stop) { return list(k).slice(start, stop === -1 ? undefined : stop + 1); },
    async lLen(k) { return list(k).length; },
  };
  return client;
}

const memoryRepo = (client, users = []) => ({
  ...createActivityLogRepository({ client, connect: async () => {}, key: 'test:activity' }),
  async findUsers(ids) { return users.filter((u) => ids.includes(String(u.user_id))); },
});

test('Nhật ký thao tác: log.operation / log.auth trong request -> ghi lô vào Redis, mới nhất trước, cắt theo giới hạn', async () => {
  const client = fakeRedis();
  const service = createActivityLogService({ repository: memoryRepo(client), maxEntries: 3, flushMs: 60000 });
  service.start();
  try {
    const log = logger.child('ActivityTest');
    RequestContextStore.run({ requestId: 'req-1', userId: 9 }, () => {
      log.operation('CREATE', 'menu', { menuId: 5, nested: { a: 1 }, list: [1, 2], token: 'a'.repeat(64) });
      log.auth('REFRESH', 9); // tự động, không ghi
      log.auth('ACCOUNT_STATUS_CHANGED', 12, 'LOCKED by 9');
    });
    log.operation('UPDATE', 'service_request', { action: 'auto_cancel', serviceRequestId: 7 }); // ngoài request = hệ thống
    await service.flush();
    const stored = client.lists.get('test:activity').map((s) => JSON.parse(s));
    assert.deepEqual(stored.map((e) => [e.type, e.action]), [['OPERATION', 'UPDATE'], ['AUTH', 'ACCOUNT_STATUS_CHANGED'], ['OPERATION', 'CREATE']]);
    const [system, auth, created] = stored;
    assert.equal(system.actor_id, null);
    assert.deepEqual([auth.actor_id, auth.subject_id, auth.detail, auth.request_id], [9, '12', 'LOCKED by 9', 'req-1']);
    // Chỉ giữ giá trị đơn, đã che token; object / mảng lồng nhau bị bỏ.
    assert.equal(created.meta.menuId, 5);
    assert.ok(!('nested' in created.meta) && !('list' in created.meta));
    assert.notEqual(created.meta.token, 'a'.repeat(64));

    // Vượt giới hạn: chỉ còn 3 dòng mới nhất.
    log.operation('DELETE', 'menu', { menuId: 6 });
    await service.flush();
    assert.equal(client.lists.get('test:activity').length, 3);
    assert.equal(JSON.parse(client.lists.get('test:activity')[0]).action, 'DELETE');
  } finally { await service.stop(); }
  // Đã tháo khỏi logger: không ghi nữa.
  logger.child('ActivityTest').operation('CREATE', 'menu', { menuId: 99 });
  assert.ok(!client.lists.get('test:activity').some((s) => s.includes('"menuId":99')));
});

test('Nhật ký thao tác: Redis lỗi thì bỏ lô, không ném lỗi; bộ đệm không phình quá giới hạn', async () => {
  const batches = [];
  let fail = true;
  const repository = { async append(entries) { if (fail) throw new Error('redis down'); batches.push(entries); } };
  const service = createActivityLogService({ repository, maxBuffer: 2 });
  for (const n of [1, 2, 3]) service.record({ type: 'OPERATION', action: 'CREATE', n });
  await service.flush(); // lỗi bị nuốt
  fail = false;
  service.record({ type: 'OPERATION', action: 'UPDATE', n: 4 });
  await service.flush();
  assert.deepEqual(batches.map((b) => b.map((e) => e.n)), [[4]]);
});

test('Nhật ký thao tác: xem theo trang, lọc, kèm tên người thao tác; tham số sai -> 400', async () => {
  const client = fakeRedis();
  const service = createActivityLogService({
    repository: memoryRepo(client, [{ user_id: '9', full_name: 'Quản trị', role_code: 'ADMIN' }]), maxEntries: 100,
  });
  for (let i = 1; i <= 5; i += 1) {
    service.record({ type: i % 2 ? 'OPERATION' : 'AUTH', action: i % 2 ? 'CREATE' : 'LOGIN_SUCCESS', entity: i % 2 ? 'menu' : null,
      actor_id: i === 5 ? 9 : null, subject_id: null, at: `2026-11-17T00:00:0${i}.000Z`, meta: { n: i } });
  }
  await service.flush();
  const page = await service.list({ limit: '2', page: '1' });
  assert.deepEqual(page.items.map((e) => e.meta.n), [5, 4]);
  assert.deepEqual(page.items[0].actor, { user_id: 9, full_name: 'Quản trị', role_code: 'ADMIN' });
  assert.equal(page.items[1].actor, null);
  assert.deepEqual(page.pagination, { page: 1, limit: 2, total: 5, totalPages: 3 });

  const ops = await service.list({ type: 'OPERATION', entity: 'menu' });
  assert.deepEqual(ops.items.map((e) => e.meta.n), [5, 3, 1]);
  assert.equal((await service.list({ actor_id: '9' })).pagination.total, 1);
  assert.equal((await service.list({ action: 'login_success' })).pagination.total, 2, 'action không phân biệt hoa thường');

  for (const query of [{ type: 'READ' }, { limit: '500' }, { actor_id: 'x' }, { entity: 'DROP TABLE' }, { foo: '1' },
    { from: '17/11/2026' }, { from: '2026-11-18', to: '2026-11-17' }]) {
    await assert.rejects(service.list(query), (e) => e.status === 400, JSON.stringify(query));
  }
});

test('Nhật ký thao tác: lọc theo ngày VN from/to (gồm hai đầu), kết hợp actor_id', async () => {
  const client = fakeRedis();
  const service = createActivityLogService({ repository: memoryRepo(client, []), maxEntries: 100 });
  // 16/11 23:30 UTC = 17/11 06:30 VN; 17/11 17:30 UTC = 18/11 00:30 VN.
  const at = ['2026-11-16T16:59:59.000Z', '2026-11-16T23:30:00.000Z', '2026-11-17T16:59:59.000Z', '2026-11-17T17:30:00.000Z'];
  at.forEach((t, i) => service.record({ type: 'OPERATION', action: 'UPDATE', entity: 'menu', actor_id: i === 2 ? 9 : 7, at: t, meta: { n: i } }));
  await service.flush();
  assert.deepEqual((await service.list({ from: '2026-11-17', to: '2026-11-17' })).items.map((e) => e.meta.n), [2, 1]);
  assert.deepEqual((await service.list({ from: '2026-11-18' })).items.map((e) => e.meta.n), [3]);
  assert.deepEqual((await service.list({ to: '2026-11-16' })).items.map((e) => e.meta.n), [0]);
  assert.deepEqual((await service.list({ from: '2026-11-17', actor_id: '9' })).items.map((e) => e.meta.n), [2]);
});

// ---------------- Dashboard ----------------

function fakeReports() {
  const calls = { summary: 0, technicians: 0, jobs: 0, openNow: 0 };
  return {
    calls,
    async summary(q) {
      calls.summary += 1;
      return { period: { ...q, days: 7 }, requests: { created: 3 }, open_now: { total: 2 },
        daily: [{ date: q.from, created: 1, completed: 0 }, { date: q.to, created: 2, completed: 1 }],
        revenue: { total: 800000, orders_counted: 2, orders_missing_amount: 0,
          daily: [{ date: q.from, amount: 300000 }, { date: q.to, amount: 500000 }] } };
    },
    async technicians(q) {
      calls.technicians += 1;
      return { period: q, items: Array.from({ length: 7 }, (_, i) => ({ technician_id: i + 1, active_jobs: 7 - i })) };
    },
    async jobs() { calls.jobs += 1; return { items: [{ request_id: 9 }], pagination: { total: 4 } }; },
    async openNow() {
      calls.openNow += 1;
      return { total: 6, by_group: { WAITING_TECHNICIAN: 1, IN_SERVICE: 2, AWAITING_PAYMENT: 1, AWAITING_ACCEPTANCE: 1, WARRANTY_REVIEW: 1 } };
    },
  };
}

function dashboard({ now = () => Date.parse('2026-11-17T03:00:00Z'), reports = fakeReports() } = {}) {
  const activity = { async list(q) { return { items: [{ action: 'CREATE', limit: q.limit }] }; } };
  const repository = () => ({ async accountCounts() {
    return [{ role_code: 'ADMIN', account_status: 'ACTIVE', count: 1 }, { role_code: 'TECHNICIAN', account_status: 'ACTIVE', count: 4 },
      { role_code: 'TECHNICIAN', account_status: 'LOCKED', count: 1 }];
  } });
  return { reports, service: createDashboardService({ reports, activity, repository, now }) };
}

test('Dashboard: trả khối theo quyền người xem; 7 ngày gần nhất theo giờ Việt Nam', async () => {
  const { service } = dashboard();
  const manager = await service.forViewer(new Set(['report.read', 'request.manage']));
  assert.deepEqual(Object.keys(manager.blocks).sort(), ['office_queue', 'operations', 'overdue_jobs', 'technicians']);
  assert.deepEqual(manager.blocks.operations.period, { from: '2026-11-11', to: '2026-11-17', days: 7 });
  assert.deepEqual(manager.blocks.operations.today, { date: '2026-11-17', created: 2, completed: 1 });
  assert.deepEqual(manager.blocks.operations.revenue, { today: 500000, last_7_days: 800000, orders_missing_amount: 0 });
  assert.equal(manager.blocks.technicians.top_by_active_jobs.length, 5);
  assert.equal(manager.blocks.technicians.total, 7);
  assert.deepEqual(manager.blocks.office_queue, { waiting_technician: 1, in_service: 2, awaiting_payment: 1,
    awaiting_acceptance: 1, warranty_review: 1, overdue: 4 });

  const admin = await service.forViewer(new Set(['account.read']));
  assert.deepEqual(Object.keys(admin.blocks).sort(), ['accounts', 'recent_activity']);
  assert.deepEqual(admin.blocks.accounts, { total: 6, by_role: { ADMIN: 1, TECHNICIAN: 5 }, by_status: { ACTIVE: 5, LOCKED: 1 } });
  assert.equal(admin.blocks.recent_activity[0].limit, 10);

  assert.deepEqual((await service.forViewer(new Set(['request.read.own']))).blocks, {});
});

test('Dashboard: cache 30 giây dùng chung giữa người xem; hết hạn thì tính lại; lỗi không bị cache', async () => {
  let t = Date.parse('2026-11-17T03:00:00Z');
  const { service, reports } = dashboard({ now: () => t });
  const viewer = new Set(['report.read', 'request.manage']);
  await Promise.all([service.forViewer(viewer), service.forViewer(viewer)]);
  assert.deepEqual(reports.calls, { summary: 1, technicians: 1, jobs: 1, openNow: 1 }, 'overdue dùng chung cho 2 khối');
  t += 31 * 1000;
  await service.forViewer(viewer);
  assert.equal(reports.calls.summary, 2);

  let fail = true;
  const flaky = fakeReports();
  flaky.openNow = async () => { if (fail) throw new Error('db down'); return { total: 0, by_group: {} }; };
  const { service: s2 } = dashboard({ reports: flaky });
  await assert.rejects(s2.forViewer(new Set(['request.manage'])), /db down/);
  fail = false;
  assert.equal((await s2.forViewer(new Set(['request.manage']))).blocks.office_queue.overdue, 4);
});

test('Dashboard và nhật ký qua HTTP: dashboard cần đăng nhập; nhật ký chỉ cho account.read', async () => {
  const tokens = { ADMIN: 'a1'.repeat(32), MANAGER: 'b2'.repeat(32) };
  const accounts = {
    [tokens.ADMIN]: { user_id: '1', role: { role_code: 'ADMIN' }, permissions: ['account.read'] },
    [tokens.MANAGER]: { user_id: '7', role: { role_code: 'MANAGER' }, permissions: ['report.read', 'request.manage'] },
  };
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw Object.assign(new Error('x'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const activityLogService = createActivityLogService({ repository: memoryRepo(fakeRedis()) });
  const server = createApp({ sessionService, activityLogService, dashboardService: dashboard().service }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = async (path, token) => {
    const r = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: r.status, body: await r.json() };
  };
  try {
    assert.equal((await get('/dashboard')).status, 401);
    const home = await get('/dashboard', tokens.MANAGER);
    assert.equal(home.body.code, 'DASHBOARD_RETRIEVED');
    assert.ok(home.body.data.blocks.operations && !home.body.data.blocks.accounts);
    assert.equal((await get('/admin/activity-logs', tokens.MANAGER)).status, 403);
    const logs = await get('/admin/activity-logs?limit=5', tokens.ADMIN);
    assert.equal(logs.status, 200);
    assert.equal(logs.body.code, 'ACTIVITY_LOGS_RETRIEVED');
    assert.deepEqual(logs.body.data.retention, { max_entries: 5000 });
  } finally { server.close(); }
});
