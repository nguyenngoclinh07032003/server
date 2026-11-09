import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { assessLateness, assessRelease } from '../src/modules/technician-jobs/technician-jobs.policy.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

test('Chính sách: mức trễ theo phút so với đầu khung giờ (giống techPolicy.js của app)', () => {
  const start = new Date('2026-11-10T01:00:00Z');
  const at = (m) => new Date(start.getTime() + m * MIN);
  assert.deepEqual(assessLateness(start, at(10)), { minutesLate: 10, tier: 'ok' });
  assert.equal(assessLateness(start, at(-30)).minutesLate, 0);
  assert.equal(assessLateness(start, at(11)).tier, 'soft');
  assert.equal(assessLateness(start, at(20)).tier, 'soft');
  assert.equal(assessLateness(start, at(21)).tier, 'mid');
  assert.equal(assessLateness(start, at(45)).tier, 'mid');
  assert.deepEqual(assessLateness(start, at(46)), { minutesLate: 46, tier: 'severe' });
  assert.equal(assessLateness(null).tier, 'ok');
});

test('Chính sách: phân loại trả việc (không còn điểm uy tín / khóa)', () => {
  const now = new Date('2026-11-10T00:00:00Z');
  const ago = (m) => new Date(now.getTime() - m * MIN);
  const later = (h) => new Date(now.getTime() + h * HOUR);
  assert.equal(assessRelease({ assignedAt: ago(5), scheduledStart: later(5), onTheWay: false }, now).severity, 'FREE');
  assert.equal(assessRelease({ assignedAt: ago(30), scheduledStart: later(5), onTheWay: false }, now).severity, 'EARLY');
  assert.equal(assessRelease({ assignedAt: ago(5), scheduledStart: later(1), onTheWay: false }, now).severity, 'NEAR');
  const onway = assessRelease({ assignedAt: ago(5), scheduledStart: later(5), onTheWay: true }, now);
  assert.equal(onway.severity, 'ONWAY');
  assert.deepEqual(Object.keys(onway).sort(), ['label', 'severity']);
});

// ---------------- HTTP với repo giả ----------------
const TECH = 'b1'.repeat(32);
const TECH2 = 'b2'.repeat(32);
const accounts = { [TECH]: { user_id: '30', role: { role_code: 'TECHNICIAN' } }, [TECH2]: { user_id: '40', role: { role_code: 'TECHNICIAN' } } };

function fakeRepo({ scheduledStart = new Date(Date.now() - 30 * MIN), activeJobs = 3 } = {}) {
  const state = {
    declines: [], progress: [], history: [], requestFields: {},
    usages: [{ usage_id: '900', visit_id: '100', material_id: '1', used_quantity: 1 }],
    job: {
      assignment_id: '500', technician_id: '30', assignment_status: 'ACTIVE', visit_id: '100',
      assigned_at: new Date(Date.now() - HOUR), started_at: null, travel_started_at: null, arrived_at: null,
      visit: {
        visit_id: '100', request_id: '1', visit_number: 1, visit_status: 'SCHEDULED', scheduled_start: scheduledStart,
        request: { request_id: '1', request_code: 'REQ-1', request_status: 'ASSIGNED', contact_phone_snapshot: '0901234567', quotations: [], items: [] },
      },
    },
  };
  const repo = {
    state,
    async findJob(id) { return String(id) === state.job.assignment_id ? structuredClone(state.job) : null; },
    async updateAssignment(_id, f) { Object.assign(state.job, f); },
    async updateVisit(_id, f) { Object.assign(state.job.visit, f); },
    async changeRequestStatus({ to, reason }) { state.job.visit.request.request_status = to; state.history.push({ to, reason }); },
    async updateRequest(_id, f) { Object.assign(state.requestFields, f); },
    async upsertTechnicianLocation() { return {}; },
    async insertDecline(d) { state.declines.push(d); },
    async findRequestStatus(id) { return { request_id: id, request_status: id === '7' ? 'RECEIVED' : 'ASSIGNED' }; },
    async insertProgress(p) { state.progress.push(p); },
    async findMaterialUsage(usageId, visitId) { return state.usages.find((u) => u.usage_id === String(usageId) && u.visit_id === String(visitId)) || null; },
    async updateMaterialUsage(usageId, f) { Object.assign(state.usages.find((u) => u.usage_id === String(usageId)), f); },
    async deleteMaterialUsage(usageId) { state.usages = state.usages.filter((u) => u.usage_id !== String(usageId)); },
    async countActiveJobs() { return activeJobs; },
    async acceptOpenRequest() { return '500'; },
    // Voucher bồi thường / xin lỗi (mẫu giống seed 20261110 + 20261116).
    async findActiveVoucherTemplate(prefix) {
      const t = { TRE20: { voucher_id: '6', discount_percent: '20.00', max_discount_amount: '100000.00' }, XINLOI: { voucher_id: '8', discount_amount: '30000.00' }, XINLOI20: { voucher_id: '9', discount_amount: '20000.00' } }[prefix];
      return t ? { ...t, code_prefix: prefix, label: `Mẫu ${prefix}`, valid_days: null } : null;
    },
    async customerIdOfRequest() { return '77'; },
    async hasIssuedVoucher(_r, voucherId) { return state.wallet.some((w) => w.voucher_id === voucherId); },
    async walletCodeExists(code) { return state.wallet.some((w) => w.voucher_code === code); },
    async insertWalletVoucher(f) { state.wallet.push(f); return f; },
  };
  state.wallet = [];
  return repo;
}

async function start(repo) {
  const technicianJobsService = createTechnicianJobsService({ transaction: async (work) => work({}), repository: () => repo, notifier: noopNotifier, billing: () => ({ async onCompleted() { return { warranty_start_date: '2026-11-09', warranty_end_date: '2027-01-08', points_awarded: 0, points_pending_formula: false }; }, async recordCashByTechnician() { return { amount: 0 }; } }) });
  const sessionService = { async authenticate(t) { if (accounts[t]) return accounts[t]; throw Object.assign(new Error('x'), { status: 401, code: 'UNAUTHENTICATED' }); } };
  const server = createApp({ sessionService, technicianJobsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/technician/jobs`;
  const call = async (method, path, body, token = TECH) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('Hành trình: xuất phát -> check-in trễ 30 phút (ghi mức trễ vào đơn, tự bắt đầu) -> tiến độ, vật tư', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    assert.equal((await call('PATCH', '/500/arrive', { latitude: 21.03, longitude: 105.78 })).body.code, 'TRAVEL_NOT_STARTED');
    const travel = await call('PATCH', '/500/travel');
    assert.equal(travel.status, 200);
    assert.ok(travel.body.data.job.travel_started_at);

    const arrive = await call('PATCH', '/500/arrive', { latitude: 21.03, longitude: 105.78, location_accuracy: 12 });
    assert.equal(arrive.status, 200);
    assert.equal(arrive.body.data.lateness.tier, 'mid');
    assert.equal('reputation_delta' in arrive.body.data.lateness, false);
    assert.deepEqual(repo.state.requestFields, {
      late_minutes: arrive.body.data.lateness.minutes_late, late_tier: 'mid',
      late_compensation_percent: '20.00', late_compensation_max: '100000.00',
    });
    // Trễ 30 phút (mức vừa) -> phát 1 mã TRE20 vào ví khách của đơn.
    assert.equal(arrive.body.data.lateness.compensation_voucher_issued, true);
    assert.equal(repo.state.wallet.length, 1);
    assert.match(repo.state.wallet[0].voucher_code, /^TRE20[A-Z0-9]{6}$/);
    assert.deepEqual([repo.state.wallet[0].customer_id, repo.state.wallet[0].source_request_id], ['77', '1']);
    assert.equal(arrive.body.data.job.visit.visit_status, 'IN_PROGRESS');
    assert.equal(arrive.body.data.job.request.request_status, 'IN_PROGRESS');
    assert.deepEqual(arrive.body.data.job.check_in, { latitude: 21.03, longitude: 105.78, accuracy: 12 });
    assert.equal('customer_qr_verified_at' in arrive.body.data.job, false);
    assert.equal((await call('PATCH', '/500/arrive', { latitude: 21.03, longitude: 105.78 })).body.code, 'ALREADY_ARRIVED');

    // Đã bỏ bước quét QR khách.
    assert.equal((await call('POST', '/500/verify-qr', { qr_code: 'HRMSS:0901234567' })).status, 404);

    // Tiến độ + sửa/xóa vật tư
    assert.equal((await call('POST', '/500/progress', { progress_percent: 60, note: 'Đã thay tụ' })).status, 201);
    assert.equal((await call('POST', '/500/progress', { progress_percent: 120 })).status, 400);
    assert.equal((await call('PATCH', '/500/materials/900', { used_quantity: 2 })).status, 200);
    assert.equal(repo.state.usages[0].used_quantity, 2);
    assert.equal((await call('PATCH', '/500/materials/999', { used_quantity: 2 })).body.code, 'MATERIAL_USAGE_NOT_FOUND');
    assert.equal((await call('DELETE', '/500/materials/900')).status, 200);
    assert.equal(repo.state.usages.length, 0);

    // Thợ khác không đụng được việc này
    assert.equal((await call('PATCH', '/500/travel', undefined, TECH2)).status, 403);
  } finally { server.close(); }
});

test('Hành trình: đến đúng giờ không ghi trễ; trả việc khi đang đi ghi mức vào end_reason, mở lại đơn', async () => {
  const repo = fakeRepo({ scheduledStart: new Date(Date.now() + 5 * MIN) });
  const { server, call } = await start(repo);
  try {
    await call('PATCH', '/500/travel');
    const arrive = await call('PATCH', '/500/arrive', { latitude: 21, longitude: 105 });
    assert.equal(arrive.body.data.lateness.tier, 'ok');
    assert.deepEqual(repo.state.requestFields, {});

    assert.equal((await call('POST', '/500/release', { reason: 'x' })).status, 400);
    const rel = await call('POST', '/500/release', { reason: 'Xe hỏng giữa đường' });
    assert.equal(rel.status, 200);
    assert.deepEqual(rel.body.data, { release: { severity: 'ONWAY', label: 'Trả việc khi đã di chuyển / đang xử lý', apology_voucher_issued: true } });
    // Đến đúng giờ: không có voucher bồi thường; trả việc khi đang làm: 1 mã XINLOI (30.000đ).
    assert.deepEqual(repo.state.wallet.map((w) => w.voucher_id), ['8']);
    assert.match(repo.state.wallet[0].voucher_code, /^XINLOI[A-Z0-9]{6}$/);
    assert.equal(repo.state.job.assignment_status, 'CANCELLED');
    assert.equal(repo.state.job.end_reason, 'Trả việc khi đã di chuyển / đang xử lý: Xe hỏng giữa đường');
    assert.equal(repo.state.job.visit.visit_status, 'SCHEDULED');
    assert.equal(repo.state.job.visit.request.request_status, 'RECEIVED');
    assert.equal(repo.state.declines.length, 1, 'đơn không hiện lại cho thợ vừa trả');
    assert.equal((await call('PATCH', '/500/travel')).body.code, 'JOB_NOT_ACTIVE');
  } finally { server.close(); }
});

test('Nhận việc: chặn khi đủ 3 việc, không còn khóa uy tín; từ chối đơn mở; route trực tuyến / uy tín đã bỏ', async () => {
  const busy = fakeRepo();
  let app = await start(busy);
  try {
    assert.equal((await app.call('POST', '/open-requests/7/accept')).body.code, 'TOO_MANY_ACTIVE_JOBS');
    assert.equal((await app.call('POST', '/open-requests/7/decline', { reason: 'Xa quá' })).status, 200);
    assert.equal(busy.state.declines[0].requestId, '7');
    assert.equal((await app.call('POST', '/open-requests/8/decline', {})).body.code, 'REQUEST_NOT_AVAILABLE');
    assert.equal((await app.call('PATCH', '/online', { is_online: true })).status, 404);
    // '/reputation' giờ rơi vào '/:id' -> id không hợp lệ.
    assert.equal((await app.call('GET', '/reputation')).body.code, 'VALIDATION_ERROR');
  } finally { app.server.close(); }

  const free = fakeRepo({ activeJobs: 0 });
  app = await start(free);
  try {
    const accepted = await app.call('POST', '/open-requests/7/accept');
    assert.equal(accepted.status, 201);
    assert.equal(accepted.body.data.job.assignment_id, 500);
  } finally { app.server.close(); }
});
