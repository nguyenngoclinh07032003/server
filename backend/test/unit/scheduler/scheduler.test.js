// Tác vụ định kỳ: báo văn phòng đơn chưa có thợ, tự hủy đơn chưa có thợ khi đã quá giờ hẹn (27/11/2026),
// nhắc / hết hạn báo giá, cảnh báo thợ chưa xuất phát.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSchedulerService } from '../../../src/modules/scheduler/scheduler.service.js';
import { SCHEDULER_POLICY } from '../../../src/modules/scheduler/scheduler.policy.js';

// Chờ thêm 24 giờ sau giờ hẹn mới hủy (tùy chọn của policy) để kiểm tra phần đếm giờ.
const CANCEL_ON = { ...SCHEDULER_POLICY, unassignedCancelAfterHours: 24 };

function fixture(policy = CANCEL_ON) {
  const past = new Date(Date.now() - 3600e3);
  const state = {
    requests: { 1: { request_id: 1, request_code: 'REQ-1', request_status: 'RECEIVED', preferred_time: new Date(Date.now() - 25 * 3600e3) },
      2: { request_id: 2, request_code: 'REQ-2', request_status: 'ASSIGNED', preferred_time: past },
      3: { request_id: 3, request_code: 'REQ-3', request_status: 'ASSIGNED', preferred_time: past } },
    due: { overdue: [{ request_id: 1 }], unassigned: [{ request_id: 1 }, { request_id: 5 }], remind: [{ quotation_id: 8 }],
      expire: [{ quotation_id: 9, request_id: 3 }], late: [{ assignment_id: 70 }] },
    claimed: new Set(), cancelled: [], sent: [], sentQuotes: new Set([9]),
  };
  const claimOnce = (key, value) => (state.claimed.has(key) ? null : (state.claimed.add(key), value));
  const repository = () => ({
    overdueUnassigned: async () => state.due.overdue,
    unassignedToAlert: async () => state.due.unassigned,
    // Như SQL thật: chỉ đánh dấu đơn còn RECEIVED và chưa báo.
    claimUnassignedAlert: async (id) => (state.requests[id]?.request_status === 'RECEIVED' ? claimOnce(`u${id}`, state.requests[id]) : null),
    quotesToRemind: async () => state.due.remind,
    claimQuoteReminder: async (id) => claimOnce(`q${id}`, { quotation_id: id, request_id: 2 }),
    quotesToExpire: async () => state.due.expire,
    findSentQuotation: async (id) => (state.sentQuotes.has(id) ? { quotation_id: id } : null),
    lateDepartures: async () => state.due.late,
    claimLateAlert: async (id) => claimOnce(`l${id}`, { technician_id: 40, request_id: 2, request_code: 'REQ-2' }),
    officeStaffIds: async () => [3, 4],
  });
  const service = createSchedulerService({
    transaction: (work) => work({}),
    repository,
    policy,
    requests: () => ({ async findRequest(id) { return state.requests[id] ?? null; } }),
    lifecycle: () => ({ async cancelByStaff(request, opts) { state.cancelled.push([request.request_id, opts.by, opts.reason]); request.request_status = 'CANCELLED_BY_STAFF'; return {}; } }),
    notifier: () => ({
      async users(ids, n, requestId) { state.sent.push([ids.join(','), n.type, String(requestId)]); },
      async requestCustomer(id, n) { state.sent.push(['customer', n.type, String(id)]); },
    }),
    payments: { async reconcilePendingPayos() { state.payosRuns = (state.payosRuns ?? 0) + 1; return 0; } },
  });
  return { state, service };
}

test('Scheduler: một lượt chạy đủ tác vụ, mỗi cảnh báo chỉ gửi một lần, hệ thống hủy đơn với changed_by = null', async () => {
  const { state, service } = fixture();
  const first = await service.runOnce();
  assert.deepEqual(first, { reconcilePayos: 0, cancelOverdueUnassigned: 1, alertUnassigned: 0, expireQuotes: 1, remindQuotes: 1, alertLateDepartures: 1, notifyExpiringWarranties: 0 });
  assert.equal(state.payosRuns, 1, 'mỗi lượt quét lại link payOS còn chờ một lần');

  // Quá giờ hẹn chưa có thợ -> hủy, người thực hiện là hệ thống (by = null); đơn vừa hủy thì không báo "chưa có thợ" nữa.
  assert.deepEqual(state.cancelled[0], [1, null, 'Hệ thống tự hủy: quá giờ hẹn nhưng chưa có thợ nhận']);
  assert.deepEqual(state.cancelled[1], [3, null, 'Hệ thống tự hủy: khách không phản hồi báo giá đúng hạn']);
  const types = state.sent.map((s) => `${s[0]}:${s[1]}`);
  assert.ok(types.includes('3,4:REQUEST_AUTO_CANCELLED'), 'văn phòng biết đơn bị tự hủy');
  assert.ok(types.includes('customer:QUOTE_REMINDER'));
  assert.ok(types.includes('3,4:TECHNICIAN_LATE') && types.includes('40:TECHNICIAN_LATE') && types.includes('customer:TECHNICIAN_DELAYED'));

  // Lượt sau: các mốc đã đánh dấu -> không gửi lại; đơn đã hủy -> không hủy lại.
  const sentBefore = state.sent.length;
  state.sentQuotes.delete(9);
  const second = await service.runOnce();
  assert.deepEqual(second, { reconcilePayos: 0, cancelOverdueUnassigned: 0, alertUnassigned: 0, expireQuotes: 0, remindQuotes: 0, alertLateDepartures: 0, notifyExpiringWarranties: 0 });
  assert.equal(state.sent.length, sentBefore);
});

test('Scheduler mặc định: chưa tới giờ hẹn thì GIỮ đơn chờ thợ (chỉ báo văn phòng); đã quá giờ hẹn mà chưa có thợ thì hủy', async () => {
  assert.equal(SCHEDULER_POLICY.unassignedCancelAfterHours, 0);

  // Giờ hẹn còn 1 tiếng nữa: không hủy, văn phòng được báo để gán tay.
  const waiting = fixture(SCHEDULER_POLICY);
  waiting.state.requests[1].preferred_time = new Date(Date.now() + 3600e3);
  const run = await waiting.service.runOnce();
  assert.equal(run.cancelOverdueUnassigned, 0);
  assert.equal(waiting.state.requests[1].request_status, 'RECEIVED', 'đơn vẫn chờ thợ');
  assert.ok(waiting.state.sent.some(([ids, type, id]) => ids === '3,4' && type === 'REQUEST_UNASSIGNED' && id === '1'));

  // Đã quá giờ hẹn 1 phút, vẫn chưa có thợ: hủy ngay (không chờ thêm 1 ngày).
  const late = fixture(SCHEDULER_POLICY);
  late.state.requests[1].preferred_time = new Date(Date.now() - 60e3);
  assert.equal(await late.service.jobs.cancelOverdueUnassigned(), 1);
  assert.deepEqual(late.state.cancelled[0], [1, null, 'Hệ thống tự hủy: quá giờ hẹn nhưng chưa có thợ nhận']);

  // null = tắt hẳn tự hủy.
  const off = fixture({ ...SCHEDULER_POLICY, unassignedCancelAfterHours: null });
  off.state.requests[1].preferred_time = new Date(Date.now() - 60e3);
  assert.equal(await off.service.jobs.cancelOverdueUnassigned(), 0);
  assert.equal(off.state.requests[1].request_status, 'RECEIVED');
});

test('Scheduler (chờ thêm 24 giờ sau giờ hẹn): đơn chưa có thợ mới quá giờ hẹn chưa tới 1 ngày -> chưa tự hủy', async () => {
  const { state, service } = fixture();
  state.requests[1].preferred_time = new Date(Date.now() - 3600e3);
  assert.equal(await service.jobs.cancelOverdueUnassigned(), 0);
  assert.equal(state.requests[1].request_status, 'RECEIVED');
});

test('Scheduler: đơn chưa có thợ đang chờ -> báo văn phòng; lỗi ở một mục không chặn mục khác, lỗi một tác vụ không chặn tác vụ khác', async () => {
  const { state, service } = fixture();
  state.due.overdue = [];
  state.requests[1].preferred_time = new Date(Date.now() + 3600e3);
  assert.equal(await service.jobs.alertUnassigned(), 1, 'đơn 5 không tồn tại -> bỏ qua, đơn 1 được báo');
  assert.deepEqual(state.sent[0], ['3,4', 'REQUEST_UNASSIGNED', '1']);

  const broken = createSchedulerService({
    transaction: (work) => work({}),
    policy: CANCEL_ON,
    repository: () => ({
      overdueUnassigned: async () => { throw new Error('db down'); },
      unassignedToAlert: async () => [{ request_id: 1 }, { request_id: 2 }],
      claimUnassignedAlert: async (id) => { if (id === 1) throw new Error('row lock timeout'); return { request_code: 'REQ-2' }; },
      quotesToRemind: async () => [], quotesToExpire: async () => [], lateDepartures: async () => [],
      officeStaffIds: async () => [3],
    }),
    notifier: () => ({ async users() {} }),
    payments: { async reconcilePendingPayos() { return 0; } },
  });
  const result = await broken.runOnce();
  assert.equal(result.cancelOverdueUnassigned, 'error');
  assert.equal(result.alertUnassigned, 1, 'đơn 1 lỗi, đơn 2 vẫn được báo');
});

test('startScheduler: chỉ chạy runOnce khi giành được khóa Redis, chạy xong giữ khóa gần hết chu kỳ; khóa bận / Redis lỗi thì bỏ qua lượt', async () => {
  const { startScheduler } = await import('../../../src/modules/scheduler/scheduler.service.js');
  const { createSchedulerLock } = await import('../../../src/modules/scheduler/scheduler-lock.repository.js');
  const { SCHEDULER_POLICY } = await import('../../../src/modules/scheduler/scheduler.policy.js');
  // Redis giả: SET NX PX + EVAL so sánh token rồi DEL (nhả khóa) hoặc PEXPIRE (giữ khóa).
  const store = new Map();
  const holds = [];
  const client = {
    async set(key, value, { NX, PX }) {
      assert.equal(NX, true); assert.ok(PX > 0);
      if (store.has(key)) return null;
      store.set(key, value); return 'OK';
    },
    async eval(script, { keys: [key], arguments: [token, ms] }) {
      if (store.get(key) !== token) return 0;
      if (script.includes('PEXPIRE')) { holds.push(Number(ms)); return 1; }
      store.delete(key); return 1;
    },
  };
  const lockA = createSchedulerLock({ client, connect: async () => {} });
  const lockB = createSchedulerLock({ client, connect: async () => {} });
  let runs = 0;
  let release;
  const service = { runOnce: () => { runs += 1; return new Promise((resolve) => { release = resolve; }); } };
  const a = startScheduler({ service, lock: lockA, intervalMs: 3600e3 });
  const b = startScheduler({ service, lock: lockB, intervalMs: 3600e3 });
  try {
    const first = a.tick();
    await new Promise((r) => setImmediate(r));
    assert.equal(runs, 1);
    // Bản B thấy khóa đang bị A giữ -> bỏ qua lượt.
    assert.equal(await b.tick(), false);
    assert.equal(runs, 1);
    release();
    assert.equal(await first, true);
    // A chạy xong vẫn giữ khóa thêm (chu kỳ - holdMarginMs): B tới nhịp của nó trong chu kỳ này vẫn bỏ qua.
    assert.deepEqual(holds, [3600e3 - SCHEDULER_POLICY.holdMarginMs]);
    assert.equal(store.size, 1);
    assert.equal(await b.tick(), false);
    assert.equal(runs, 1);
    store.clear(); // khóa hết hạn -> chu kỳ sau bản nào tới trước thì chạy
    // Lượt lỗi: nhả khóa ngay để bản khác thử lại sớm.
    const failing = startScheduler({ service: { runOnce: async () => { throw new Error('boom'); } },
      lock: lockB, intervalMs: 3600e3 });
    assert.equal(await failing.tick(), false); // lỗi được bắt, không thành unhandled rejection
    failing.stop();
    assert.equal(store.size, 0, 'lượt lỗi nhả khóa');
    // Khóa của bản khác (token khác) không bị nhả nhầm.
    store.set('hrmss:scheduler:lock', 'other-token');
    assert.equal(await lockA.release('mine'), false);
    assert.equal(store.get('hrmss:scheduler:lock'), 'other-token');
    store.clear();
    // Redis lỗi -> không chạy lượt nào (không có khóa thì không chạy).
    const broken = startScheduler({ service, intervalMs: 3600e3,
      lock: { acquire: async () => { throw new Error('redis down'); }, release: async () => assert.fail('no token') } });
    assert.equal(await broken.tick(), false);
    broken.stop();
    assert.equal(runs, 1);
  } finally { a.stop(); b.stop(); }
});
