import { noopNotifier, recordingNotifier } from '../src/modules/notifications/notifications.notifier.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { assessLateness, assessRelease } from '../src/modules/technician-jobs/technician-jobs.policy.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

// Luật trễ: từ app bc327f8 (23/11/2026) app bỏ hàm tự tính (assessLateness / slotEndTs) và đọc late_minutes do server
// trả, nên backend là nơi tính duy nhất. Bảng dưới chốt đúng luật đang chạy (trước đây khớp từng ca với hàm của app):
// trễ tính từ CUỐI khung giờ (không có cuối khung: đầu khung + 60 phút); mới nhận ca <= 45 phút: không trễ;
// ca gấp (nhận + 30 phút muộn hơn cuối khung): tính từ lúc nhận + 30 phút; trần 60 phút;
// mức: <= 10 phút ok, <= 20 soft, <= 45 mid, còn lại severe.
test('Chính sách: mức trễ (cuối khung giờ, 45 phút sau nhận ca, ca gấp, trần 60 phút)', () => {
  const start = Date.parse('2026-11-10T08:00:00+07:00');
  const end = Date.parse('2026-11-10T10:00:00+07:00');
  const at = (m) => end + m * MIN;
  const check = (label, { now, acceptedAt = null, noEnd = false }, minutesLate, tier) => {
    const got = assessLateness({ scheduledStart: new Date(start), scheduledEnd: noEnd ? null : new Date(end),
      acceptedAt: acceptedAt == null ? null : new Date(acceptedAt) }, now);
    assert.deepEqual(got, { minutesLate, tier }, label);
  };
  // Nhận ca từ hôm trước (hoặc không có giờ nhận): tính từ cuối khung.
  for (const acceptedAt of [null, start - 24 * HOUR]) {
    const who = acceptedAt == null ? 'không có giờ nhận' : 'nhận từ hôm trước';
    check(`${who}: trước cuối khung`, { now: at(-60), acceptedAt }, 0, 'ok');
    check(`${who}: đúng cuối khung`, { now: at(0), acceptedAt }, 0, 'ok');
    check(`${who}: trễ 10`, { now: at(10), acceptedAt }, 10, 'ok');
    check(`${who}: trễ 11`, { now: at(11), acceptedAt }, 11, 'soft');
    check(`${who}: trễ 20`, { now: at(20), acceptedAt }, 20, 'soft');
    check(`${who}: trễ 21`, { now: at(21), acceptedAt }, 21, 'mid');
    check(`${who}: trễ 45`, { now: at(45), acceptedAt }, 45, 'mid');
    check(`${who}: trễ 46`, { now: at(46), acceptedAt }, 46, 'severe');
    check(`${who}: trần 60`, { now: at(300), acceptedAt }, 60, 'severe');
  }
  // Vừa nhận ca trong 45 phút: coi như đang đến, không trễ.
  check('mới nhận 20 phút', { now: at(120), acceptedAt: at(100) }, 0, 'ok');
  check('mới nhận đúng 45 phút', { now: at(120), acceptedAt: at(75) }, 0, 'ok');
  // Ca gấp: nhận 10 phút sau cuối khung -> mốc = nhận + 30 phút.
  check('ca gấp: 50 phút sau nhận', { now: at(60), acceptedAt: at(10) }, 20, 'soft');
  check('ca gấp: 100 phút sau nhận', { now: at(110), acceptedAt: at(10) }, 60, 'severe');
  // Không có cuối khung: đầu khung + 60 phút.
  check('không có cuối khung', { now: start + 75 * MIN, noEnd: true }, 15, 'soft');
  assert.deepEqual(assessLateness({ scheduledStart: null }), { minutesLate: 0, tier: 'ok' });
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
const CUSTOMER = 'b3'.repeat(32);
const OTHER_CUSTOMER = 'b4'.repeat(32);
const accounts = {
  [TECH]: { user_id: '30', role: { role_code: 'TECHNICIAN' } },
  [TECH2]: { user_id: '40', role: { role_code: 'TECHNICIAN' } },
  [CUSTOMER]: { user_id: '60', role: { role_code: 'CUSTOMER' } },
  [OTHER_CUSTOMER]: { user_id: '61', role: { role_code: 'CUSTOMER' } },
};

// Khung giờ hẹn 2 tiếng đã kết thúc 30 phút trước, thợ nhận việc từ hôm qua -> trễ 30 phút (mức vừa, luật app mới).
function fakeRepo({ scheduledStart = new Date(Date.now() - 150 * MIN), activeJobs = 3 } = {}) {
  const state = {
    declines: [], progress: [], history: [], requestFields: {},
    usages: [{ usage_id: '900', visit_id: '100', material_id: '1', used_quantity: 1 }],
    job: {
      assignment_id: '500', technician_id: '30', assignment_status: 'ACTIVE', visit_id: '100',
      assigned_at: new Date(Date.now() - 24 * HOUR), started_at: null, travel_started_at: null, arrived_at: null,
      visit: {
        visit_id: '100', request_id: '1', visit_number: 1, visit_status: 'SCHEDULED', scheduled_start: scheduledStart,
        scheduled_end: new Date(scheduledStart.getTime() + 2 * HOUR),
        request: { request_id: '1', request_code: 'REQ-1', request_status: 'ASSIGNED', contact_phone_snapshot: '0901234567', quotations: [], items: [] },
      },
    },
  };
  const repo = {
    state,
    async lockRequestOfAssignment(id) { return String(id) === state.job.assignment_id ? state.job.visit.request_id : null; },
    async findJob(id) { return String(id) === state.job.assignment_id ? structuredClone(state.job) : null; },
    async updateAssignment(_id, f) { Object.assign(state.job, f); },
    async updateVisit(_id, f) { Object.assign(state.job.visit, f); },
    async changeRequestStatus({ to, reason }) { state.job.visit.request.request_status = to; state.history.push({ to, reason }); },
    async updateRequest(_id, f) { Object.assign(state.requestFields, f); },
    async upsertTechnicianLocation() { return {}; },
    async insertDecline(d) { state.declines.push(d); },
    async rejectPendingQuotations(requestId, reason) { state.rejectedQuotes = [requestId, reason]; },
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
    async customerUserIdOfRequest(id) { return String(id) === '1' ? '60' : null; },
    async findCustomerByUserId(id) { return String(id) === '60' ? { customer_id: '77' } : null; },
    async findTrackingRequest() { return { ...state.job.visit.request, customer_id: '77' }; },
    async findTracking() { return { assignment: state.job, arrivalAssignments: [{ ...state.job, visit_status: state.job.visit.visit_status }] }; },
    async hasIssuedVoucher(_r, voucherId) { return state.wallet.some((w) => w.voucher_id === voucherId); },
    async walletCodeExists(code) { return state.wallet.some((w) => w.voucher_code === code); },
    async insertWalletVoucher(f) { state.wallet.push(f); return f; },
  };
  state.wallet = [];
  return repo;
}

async function start(repo, notifier = noopNotifier) {
  const technicianJobsService = createTechnicianJobsService({ dispatch: noopDispatch, transaction: async (work) => work({}), repository: () => repo, notifier, billing: () => ({ async onCompleted() { return { warranty_start_date: '2026-11-09', warranty_end_date: '2027-01-08', points_awarded: 0, points_pending_formula: false }; }, async recordCashByTechnician() { return { amount: 0 }; }, async settleAfterWork() { return 'PENDING_PAYMENT'; } }) });
  const customerRequestsService = createCustomerRequestsService({ repository: () => repo });
  const sessionService = { async authenticate(t) { if (accounts[t]) return accounts[t]; throw Object.assign(new Error('x'), { status: 401, code: 'UNAUTHENTICATED' }); } };
  const server = createApp({ sessionService, technicianJobsService, customerRequestsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (method, path, body, token = TECH) => {
    const endpoint = path.startsWith('/customer/') ? path : '/technician/jobs' + path;
    const r = await fetch(base + endpoint, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('The customer can confirm a pending arrival once while the GPS is unavailable', async (t) => {
  const repo = fakeRepo();
  const notifier = recordingNotifier();
  const { server, call } = await start(repo, notifier);
  t.after(() => server.close());
  const report = '/500/arrival-confirmation';
  const confirm = '/customer/requests/1/arrival-confirmation/500';
  assert.equal((await call('POST', report)).body.code, 'TRAVEL_NOT_STARTED');
  await call('PATCH', '/500/travel');
  assert.equal((await call('POST', report, undefined, TECH2)).status, 404);
  assert.equal((await call('PATCH', confirm, undefined, CUSTOMER)).body.code, 'ARRIVAL_CONFIRMATION_NOT_PENDING');

  const pending = await call('POST', report);
  assert.equal(pending.status, 200);
  const requestedAt = pending.body.data.job.arrival_confirmation_requested_at;
  assert.ok(requestedAt);
  assert.equal(pending.body.data.job.arrived_at, null);
  assert.equal(pending.body.data.job.visit.visit_status, 'SCHEDULED');
  assert.equal((await call('PATCH', '/500/start')).body.code, 'CHECK_IN_REQUIRED');
  assert.equal((await call('POST', report)).body.data.job.arrival_confirmation_requested_at, requestedAt);
  assert.equal(notifier.sent.filter((notice) => notice.type === 'TECH_ARRIVAL_CONFIRMATION_REQUESTED').length, 1);
  const tracking = await call('GET', '/customer/requests/1/tracking', undefined, CUSTOMER);
  assert.deepEqual(tracking.body.data.arrival_confirmation_requests, [
    { assignment_id: 500, technician_id: 30, requested_at: requestedAt },
  ]);
  assert.equal((await call('PATCH', confirm, undefined, OTHER_CUSTOMER)).status, 404);
  assert.equal((await call('PATCH', confirm.replace('/requests/1/', '/requests/2/'), undefined, CUSTOMER)).status, 404);

  const confirmed = await call('PATCH', confirm, undefined, CUSTOMER);
  assert.equal(confirmed.status, 200);
  const refreshed = (await call('GET', '/500')).body.data.job;
  assert.equal(refreshed.arrived_at, confirmed.body.data.arrived_at);
  assert.ok(refreshed.arrived_at);
  assert.equal(refreshed.arrival_method, 'CUSTOMER_CONFIRMATION');
  assert.equal(refreshed.check_in, null);
  assert.equal(refreshed.visit.visit_status, 'IN_PROGRESS');
  assert.equal(refreshed.request.request_status, 'IN_PROGRESS');
  assert.equal((await call('PATCH', confirm, undefined, CUSTOMER)).body.data.arrived_at, refreshed.arrived_at);
  assert.equal(repo.state.history.length, 1);
  assert.equal(repo.state.wallet.length, 1);
  assert.deepEqual((await call('GET', '/customer/requests/1/tracking', undefined, CUSTOMER)).body.data.arrival_confirmation_requests, []);
});

test('GPS can finish a pending arrival and invalidate the old confirmation action', async (t) => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  t.after(() => server.close());
  await call('PATCH', '/500/travel');
  assert.equal((await call('POST', '/500/arrival-confirmation')).status, 200);
  const gps = await call('PATCH', '/500/arrive', { latitude: 21, longitude: 105 });
  assert.equal(gps.status, 200);
  assert.equal(gps.body.data.job.arrival_method, 'GPS');
  assert.equal(gps.body.data.job.arrival_confirmation_requested_at, null);
  assert.equal((await call('PATCH', '/customer/requests/1/arrival-confirmation/500', undefined, CUSTOMER)).body.code, 'ALREADY_ARRIVED');
});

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
    assert.equal((await call('PATCH', '/500/travel', undefined, TECH2)).status, 404);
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
    assert.deepEqual(rel.body.data, { release: { severity: 'ONWAY', label: 'Trả việc khi đã di chuyển / đang xử lý', apology_voucher_issued: true, reassigned: false } });
    // Đến đúng giờ: không có voucher bồi thường; trả việc khi đang làm: 1 mã XINLOI (30.000đ).
    assert.deepEqual(repo.state.wallet.map((w) => w.voucher_id), ['8']);
    assert.match(repo.state.wallet[0].voucher_code, /^XINLOI[A-Z0-9]{6}$/);
    assert.equal(repo.state.job.assignment_status, 'CANCELLED');
    assert.equal(repo.state.job.end_reason, 'Trả việc khi đã di chuyển / đang xử lý: Xe hỏng giữa đường');
    assert.equal(repo.state.job.visit.visit_status, 'SCHEDULED');
    assert.equal(repo.state.job.visit.request.request_status, 'RECEIVED');
    assert.equal(repo.state.declines.length, 1, 'đơn không hiện lại cho thợ vừa trả');
    assert.deepEqual(repo.state.rejectedQuotes, [repo.state.job.visit.request_id, 'Thợ trả việc: Xe hỏng giữa đường'], 'báo giá chờ của thợ cũ bị đóng');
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
