import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { assessLateness, assessRelease, lockStatus, qrMatches } from '../src/modules/technician-jobs/technician-jobs.policy.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

test('Chính sách: mức trễ theo phút so với đầu khung giờ (giống techPolicy.js của app)', () => {
  const start = new Date('2026-11-10T01:00:00Z');
  const at = (m) => new Date(start.getTime() + m * MIN);
  assert.deepEqual(assessLateness(start, at(10)), { minutesLate: 10, tier: 'ok', points: 0, lockMs: 0 });
  assert.equal(assessLateness(start, at(-30)).minutesLate, 0);
  assert.equal(assessLateness(start, at(11)).tier, 'soft');
  assert.equal(assessLateness(start, at(20)).points, 5);
  assert.equal(assessLateness(start, at(21)).tier, 'mid');
  assert.equal(assessLateness(start, at(45)).points, 10);
  const severe = assessLateness(start, at(46));
  assert.equal(severe.tier, 'severe');
  assert.equal(severe.points, 20);
  assert.equal(severe.lockMs, 4 * HOUR);
  assert.equal(assessLateness(null).tier, 'ok');
});

test('Chính sách: mức phạt trả việc, khóa uy tín, khớp QR', () => {
  const now = new Date('2026-11-10T00:00:00Z');
  const ago = (m) => new Date(now.getTime() - m * MIN);
  const later = (h) => new Date(now.getTime() + h * HOUR);
  assert.equal(assessRelease({ assignedAt: ago(5), scheduledStart: later(5), onTheWay: false }, now).severity, 'FREE');
  assert.equal(assessRelease({ assignedAt: ago(30), scheduledStart: later(5), onTheWay: false }, now).severity, 'EARLY');
  assert.equal(assessRelease({ assignedAt: ago(5), scheduledStart: later(1), onTheWay: false }, now).severity, 'NEAR');
  const onway = assessRelease({ assignedAt: ago(5), scheduledStart: later(5), onTheWay: true }, now);
  assert.deepEqual([onway.severity, onway.points, onway.lockMs], ['ONWAY', 25, 24 * HOUR]);

  assert.equal(lockStatus(null).locked, false);
  assert.equal(lockStatus({ reputation_score: 59 }).locked, true);
  assert.equal(lockStatus({ reputation_score: 90, locked_until: later(1) }, now).locked, true);
  assert.equal(lockStatus({ reputation_score: 90, locked_until: ago(1) }, now).locked, false);

  assert.equal(qrMatches('HRMSS:0901234567', '0901234567'), true);
  assert.equal(qrMatches('0901 234 567', '0901234567'), true);
  assert.equal(qrMatches('AUTO_SCAN', '0901234567'), false);
  assert.equal(qrMatches('4567', '0901234567'), false, 'không chấp nhận chỉ 4 số cuối');
  assert.equal(qrMatches('HRMSS:0901234567', ''), false);
});

// ---------------- HTTP với repo giả ----------------
const TECH = 'b1'.repeat(32);
const TECH2 = 'b2'.repeat(32);
const accounts = { [TECH]: { user_id: '30', role: { role_code: 'TECHNICIAN' } }, [TECH2]: { user_id: '40', role: { role_code: 'TECHNICIAN' } } };

function fakeRepo({ scheduledStart = new Date(Date.now() - 30 * MIN), reputation = null } = {}) {
  const state = {
    events: [], declines: [], progress: [], history: [], requestFields: {}, reputation, online: null,
    usages: [{ usage_id: '900', visit_id: '100', material_id: '1', used_quantity: 1 }],
    job: {
      assignment_id: '500', technician_id: '30', assignment_status: 'ACTIVE', visit_id: '100',
      assigned_at: new Date(Date.now() - HOUR), started_at: null, travel_started_at: null, arrived_at: null, customer_qr_verified_at: null,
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
    async insertReputationEvent(e) { state.events.push(e); },
    async findReputation() { return state.reputation; },
    async setOnline(_t, v) { state.online = v; },
    async listReputationEvents() { return []; },
    async upsertTechnicianLocation() { return {}; },
    async insertDecline(d) { state.declines.push(d); },
    async findRequestStatus(id) { return { request_id: id, request_status: id === '7' ? 'RECEIVED' : 'ASSIGNED' }; },
    async insertProgress(p) { state.progress.push(p); },
    async findMaterialUsage(usageId, visitId) { return state.usages.find((u) => u.usage_id === String(usageId) && u.visit_id === String(visitId)) || null; },
    async updateMaterialUsage(usageId, f) { Object.assign(state.usages.find((u) => u.usage_id === String(usageId)), f); },
    async deleteMaterialUsage(usageId) { state.usages = state.usages.filter((u) => u.usage_id !== String(usageId)); },
    async countActiveJobs() { return 3; },
    async acceptOpenRequest() { return '500'; },
  };
  return repo;
}

async function start(repo) {
  const technicianJobsService = createTechnicianJobsService({ transaction: async (work) => work({}), repository: () => repo, notifier: noopNotifier });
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

test('Hành trình: xuất phát -> check-in trễ 30 phút (trừ 10 uy tín, ghi mức trễ, tự bắt đầu) -> quét QR (+1 một lần)', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    assert.equal((await call('PATCH', '/500/arrive', { latitude: 21.03, longitude: 105.78 })).body.code, 'TRAVEL_NOT_STARTED');
    const travel = await call('PATCH', '/500/travel');
    assert.equal(travel.status, 200);
    assert.ok(travel.body.data.job.travel_started_at);
    assert.equal((await call('POST', '/500/verify-qr', { qr_code: 'HRMSS:0901234567' })).body.code, 'NOT_ARRIVED');

    const arrive = await call('PATCH', '/500/arrive', { latitude: 21.03, longitude: 105.78, location_accuracy: 12 });
    assert.equal(arrive.status, 200);
    assert.equal(arrive.body.data.lateness.tier, 'mid');
    assert.equal(arrive.body.data.lateness.reputation_delta, -10);
    assert.deepEqual(repo.state.requestFields, { late_minutes: arrive.body.data.lateness.minutes_late, late_tier: 'mid' });
    const late = repo.state.events[0];
    assert.equal(late.event_type, 'LATE_ARRIVAL');
    assert.equal(late.severity, 'MID');
    assert.equal(late.score_delta, -10);
    assert.equal(arrive.body.data.job.visit.visit_status, 'IN_PROGRESS');
    assert.equal(arrive.body.data.job.request.request_status, 'IN_PROGRESS');
    assert.deepEqual(arrive.body.data.job.check_in, { latitude: 21.03, longitude: 105.78, accuracy: 12 });
    assert.equal((await call('PATCH', '/500/arrive', { latitude: 21.03, longitude: 105.78 })).body.code, 'ALREADY_ARRIVED');

    assert.equal((await call('POST', '/500/verify-qr', { qr_code: 'HRMSS:0999999999' })).body.code, 'QR_MISMATCH');
    const qr = await call('POST', '/500/verify-qr', { qr_code: 'HRMSS:0901234567' });
    assert.equal(qr.body.data.reputation_delta, 1);
    assert.equal((await call('POST', '/500/verify-qr', { qr_code: '0901234567' })).body.data.reputation_delta, 0);
    assert.equal(repo.state.events.filter((e) => e.event_type === 'CUSTOMER_QR_VERIFIED').length, 1);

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

test('Hành trình: đến đúng giờ không trừ uy tín; trả việc khi đang đi bị trừ 25, khóa 24h, mở lại đơn', async () => {
  const repo = fakeRepo({ scheduledStart: new Date(Date.now() + 5 * MIN) });
  const { server, call } = await start(repo);
  try {
    await call('PATCH', '/500/travel');
    const arrive = await call('PATCH', '/500/arrive', { latitude: 21, longitude: 105 });
    assert.equal(arrive.body.data.lateness.tier, 'ok');
    assert.equal(repo.state.events.length, 0);

    assert.equal((await call('POST', '/500/release', { reason: 'x' })).status, 400);
    const rel = await call('POST', '/500/release', { reason: 'Xe hỏng giữa đường' });
    assert.equal(rel.status, 200);
    assert.equal(rel.body.data.release.severity, 'ONWAY');
    assert.equal(rel.body.data.release.reputation_delta, -25);
    const ev = repo.state.events.at(-1);
    assert.equal(ev.event_type, 'CANCEL_AFTER_ACCEPT');
    assert.ok(ev.lock_until > new Date(Date.now() + 23 * HOUR));
    assert.equal(repo.state.job.assignment_status, 'CANCELLED');
    assert.equal(repo.state.job.visit.visit_status, 'SCHEDULED');
    assert.equal(repo.state.job.visit.request.request_status, 'RECEIVED');
    assert.equal(repo.state.declines.length, 1, 'đơn không hiện lại cho thợ vừa trả');
    assert.equal((await call('PATCH', '/500/travel')).body.code, 'JOB_NOT_ACTIVE');
  } finally { server.close(); }
});

test('Uy tín: không bật trực tuyến / nhận việc khi bị khóa hoặc đủ 3 việc; từ chối đơn mở; route cố định không bị /:id nuốt', async () => {
  const locked = fakeRepo({ reputation: { reputation_score: 55, is_online: false } });
  let app = await start(locked);
  try {
    const on = await app.call('PATCH', '/online', { is_online: true });
    assert.equal(on.status, 409);
    assert.equal(on.body.code, 'TECHNICIAN_LOCKED');
    assert.equal((await app.call('PATCH', '/online', { is_online: false })).status, 200);
    assert.equal((await app.call('PATCH', '/online', { is_online: 'yes' })).status, 400);
    assert.equal((await app.call('POST', '/open-requests/7/accept')).body.code, 'TECHNICIAN_LOCKED');
    const rep = await app.call('GET', '/reputation');
    assert.equal(rep.status, 200);
    assert.equal(rep.body.data.reputation.reputation_score, 55);
    assert.equal(rep.body.data.reputation.locked, true);
  } finally { app.server.close(); }

  const busy = fakeRepo();
  app = await start(busy);
  try {
    assert.equal((await app.call('PATCH', '/online', { is_online: true })).status, 200);
    assert.equal(busy.state.online, true);
    assert.equal((await app.call('POST', '/open-requests/7/accept')).body.code, 'TOO_MANY_ACTIVE_JOBS');
    assert.equal((await app.call('POST', '/open-requests/7/decline', { reason: 'Xa quá' })).status, 200);
    assert.equal(busy.state.declines[0].requestId, '7');
    assert.equal((await app.call('POST', '/open-requests/8/decline', {})).body.code, 'REQUEST_NOT_AVAILABLE');
  } finally { app.server.close(); }
});
