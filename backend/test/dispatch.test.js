import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { rankCandidates, planTeam, INELIGIBLE, evaluateCandidate, LOCATION_FRESH_MS, MAX_DISTANCE_M } from '../src/modules/dispatch/dispatch.policy.js';
import { createDispatchOps, createDispatchService, noopDispatch } from '../src/modules/dispatch/dispatch.service.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';

// Một dòng ứng viên như dispatch.repository.candidateRows trả về (mặc định: đủ điều kiện, chưa có việc,
// đơn chưa có tọa độ nên không xét luật bán kính; test khoảng cách truyền HOME).
const row = (id, extra = {}) => ({
  user_id: id, full_name: `Thợ ${id}`, employee_code: `T${id}`, accepting: true, specialty_ok: true,
  active_jobs: 0, time_conflict: false, declined: false, rating_avg: null, last_assigned_at: null, preferred: false,
  request_lat: null, request_lng: null, tech_lat: null, tech_lng: null, ...extra,
});
// Tọa độ nhà khách mẫu (Hoàn Kiếm).
const HOME = { request_lat: '21.0285', request_lng: '105.8542' };

test('Dispatch: chấm điểm và lý do không đủ điều kiện', () => {
  const ranked = rankCandidates([
    row(1, { active_jobs: 2 }),
    row(2, { ...HOME, active_jobs: 0, rating_avg: 5, tech_lat: '21.0290', tech_lng: '105.8542' }),
    row(3, { accepting: false }),
    row(4, { specialty_ok: false, time_conflict: true }),
    row(5, { active_jobs: 3 }),
    row(6, { declined: true }),
  ]);
  // Đủ điều kiện trước (theo điểm); thợ không đủ điều kiện vẫn xếp theo điểm để văn phòng xem.
  assert.deepEqual(ranked.map((c) => c.technician_id), [2, 1, 3, 4, 6, 5]);
  assert.equal(ranked[0].eligible, true);
  assert.equal(ranked[0].distance_m, 56);
  // 0,4 × 1 (không việc) + 0,35 × (1 - 56/20000) + 0,25 × 1 (5 sao)
  assert.equal(ranked[0].score, 0.999);
  // Thiếu tọa độ / chưa có sao -> điểm trung bình 0,5.
  assert.equal(ranked[1].score, Math.round((0.4 / 3 + 0.35 * 0.5 + 0.25 * 0.5) * 1000) / 1000);
  assert.deepEqual(ranked.find((c) => c.technician_id === 4).reasons, [INELIGIBLE.SPECIALTY_MISMATCH, INELIGIBLE.TIME_CONFLICT]);
  assert.deepEqual(ranked.find((c) => c.technician_id === 5).reasons, [INELIGIBLE.MAX_ACTIVE_JOBS]);
  // Văn phòng được bỏ qua việc thợ từng từ chối đơn.
  assert.equal(rankCandidates([row(6, { declined: true })], { ignore: [INELIGIBLE.DECLINED] })[0].eligible, true);
});

test('Dispatch: thợ khách chỉ định được ưu tiên nếu đủ điều kiện, không thì xếp như thường', () => {
  const ranked = rankCandidates([row(1, { rating_avg: 5 }), row(2, { preferred: true, active_jobs: 2 })]);
  assert.equal(ranked[0].technician_id, 2);
  const busy = rankCandidates([row(1), row(2, { preferred: true, active_jobs: 3 })]);
  assert.equal(busy[0].technician_id, 1);
});

test('Dispatch: vị trí thợ càng cũ thì điểm khoảng cách càng về 0,5; quá 30 phút coi như không biết vị trí', () => {
  // Thợ cách nhà khách ~2 km: điểm khoảng cách gốc = 1 - 2000/20000 = 0,9.
  const at = (ageS) => evaluateCandidate(row(1, { ...HOME, tech_lat: '21.0465', tech_lng: '105.8542', tech_location_age_s: ageS }));
  const distanceScore = (c) => (c.score - 0.4 * 1 - 0.25 * 0.5) / 0.35;
  const fresh = at(0);
  assert.ok(Math.abs(fresh.distance_m - 2002) <= 2);
  assert.ok(Math.abs(distanceScore(fresh) - 0.9) < 0.01);
  // 15 phút: độ mới 0,5 -> 0,5 + (0,9 - 0,5) × 0,5 = 0,7.
  assert.ok(Math.abs(distanceScore(at(15 * 60)) - 0.7) < 0.01);
  // Đúng 30 phút và cũ hơn: bỏ vị trí, không trả khoảng cách cho văn phòng, điểm trung bình 0,5, bị loại NO_LOCATION.
  for (const ageS of [30 * 60, 12 * 3600]) {
    const stale = at(ageS);
    assert.equal(stale.distance_m, null);
    assert.ok(Math.abs(distanceScore(stale) - 0.5) < 0.01);
    assert.deepEqual([stale.eligible, stale.reasons], [false, [INELIGIBLE.NO_LOCATION]]);
  }
  assert.equal(LOCATION_FRESH_MS, 30 * 60 * 1000);
});

test('Dispatch: luật bán kính 20 km chỉ xét khi đơn có tọa độ; văn phòng không bỏ qua được', () => {
  // ~19,9 km vẫn được; ~20,1 km bị TOO_FAR (chặn cả vào đội).
  const near = evaluateCandidate(row(1, { ...HOME, tech_lat: '21.2075', tech_lng: '105.8542' }));
  const far = evaluateCandidate(row(2, { ...HOME, tech_lat: '21.2095', tech_lng: '105.8542' }));
  assert.ok(near.distance_m <= MAX_DISTANCE_M && far.distance_m > MAX_DISTANCE_M);
  assert.deepEqual([near.eligible, near.reasons], [true, []]);
  assert.deepEqual([far.eligible, far.team_eligible, far.reasons], [false, false, [INELIGIBLE.TOO_FAR]]);
  // Đơn có tọa độ, thợ không có vị trí -> NO_LOCATION.
  assert.deepEqual(evaluateCandidate(row(3, HOME)).reasons, [INELIGIBLE.NO_LOCATION]);
  // Đơn không có tọa độ -> không xét luật (thợ không vị trí vẫn đủ điều kiện, điểm khoảng cách 0,5).
  assert.equal(evaluateCandidate(row(4)).eligible, true);
  // ignore kiểu văn phòng (bỏ qua DECLINED) không gỡ được 2 lý do này.
  assert.equal(rankCandidates([row(2, { ...HOME, tech_lat: '21.2095', tech_lng: '105.8542' })], { ignore: [INELIGIBLE.DECLINED] })[0].eligible, false);
});

// Repository giả cho phần tự gán.
function fakeRepo({ status = 'RECEIVED', rows = [], counts = {} } = {}) {
  const calls = { assignments: [], opened: [], locks: [] };
  return {
    calls,
    async findRequest(id) { return { request_id: id, request_code: 'REQ-9', request_status: status }; },
    async candidateRows() { return rows; },
    async lockTechnician(id) { calls.locks.push(id); },
    async countActiveJobs(id) { return counts[id] ?? 0; },
    async createAssignment(a) { calls.assignments.push(a); return 77; },
    async openToMarket(id) { calls.opened.push(id); },
  };
}
const fakeNotify = (sent) => ({
  async users(ids, n) { sent.push(['users', ids.map(String).sort().join(','), n.type]); },
  async requestCustomer(id, n) { sent.push(['customer', String(id), n.type]); },
});

test('Dispatch: tự gán thợ điểm cao nhất; thợ vừa đủ 3 việc (sau khi khóa) bị bỏ qua', async () => {
  const sent = [];
  const repo = fakeRepo({ rows: [row(1, { rating_avg: 5 }), row(2)], counts: { 1: 3 } });
  const result = await createDispatchOps({ repo, notify: fakeNotify(sent) }).autoAssign('9', { actorId: '57' });
  assert.deepEqual(result, { assigned: true, opened_to_market: false, technician_id: 2, assignment_id: 77, preferred: false });
  assert.deepEqual(repo.calls.locks, [1, 2]);
  const a = repo.calls.assignments[0];
  assert.deepEqual([a.technicianId, a.assignedBy, a.source, a.changedBy], [2, 2, 'SYSTEM', '57']);
  assert.deepEqual(sent, [['users', '2', 'JOB_ASSIGNED'], ['customer', '9', 'TECH_ASSIGNED']]);
});

test('Dispatch: không ai đủ điều kiện -> mở cho thợ tự nhận, chỉ báo thợ đúng chuyên môn đang nhận việc', async () => {
  const sent = [];
  const repo = fakeRepo({ rows: [
    row(1, { active_jobs: 3 }), row(2, { time_conflict: true }),
    row(3, { accepting: false }), row(4, { specialty_ok: false }), row(5, { declined: true }),
  ] });
  const result = await createDispatchOps({ repo, notify: fakeNotify(sent) }).autoAssign('9', { actorId: '57' });
  assert.deepEqual(result, { assigned: false, opened_to_market: true });
  assert.deepEqual(repo.calls.opened, ['9']);
  assert.deepEqual(sent, [['users', '1,2', 'NEW_OPEN_REQUEST']]);
  // Đơn không còn chờ thợ: không làm gì.
  const done = fakeRepo({ status: 'ASSIGNED', rows: [row(1)] });
  assert.deepEqual(await createDispatchOps({ repo: done, notify: fakeNotify([]) }).autoAssign('9', { actorId: '57' }), { assigned: false, opened_to_market: false });
  assert.equal(done.calls.assignments.length, 0);
});

// ---- API văn phòng ----
// Điều phối (candidates / assign) cần schedule.manage: chỉ MANAGER mặc định; OFFICE_STAFF chỉ xem đơn, thu tiền.
const tokens = { MANAGER: 'd4'.repeat(32), STAFF: 'e5'.repeat(32), TECH: 'f6'.repeat(32) };
const sessionService = {
  async authenticate(t) {
    if (t === tokens.MANAGER) return { user_id: '30', role: { role_code: 'MANAGER' } };
    if (t === tokens.STAFF) return { user_id: '31', role: { role_code: 'OFFICE_STAFF' } };
    if (t === tokens.TECH) return { user_id: '54', role: { role_code: 'TECHNICIAN' } };
    throw Object.assign(new Error('x'), { status: 401, code: 'UNAUTHENTICATED' });
  },
};

function officeRepo({ status = 'RECEIVED', active = null, rows = [row(54), row(55, { declined: true }), row(56, { specialty_ok: false })] } = {}) {
  const state = { assignments: [], ended: [], status };
  return {
    state,
    async findRequest(id) { return String(id) === '9' ? { request_id: '9', request_code: 'REQ-9', request_status: state.status } : null; },
    async candidateRows() { return rows; },
    async findActiveAssignment() { return active; },
    async findActiveTeam() { return active ? [{ ...active, assignment_role: 'LEAD' }] : []; },
    async lockTechnician() {},
    async countActiveJobs() { return 0; },
    async endAssignment(id, reason) { state.ended.push([id, reason]); },
    async createAssignment(a) { state.assignments.push(a); state.status = 'ASSIGNED'; return 88; },
    async listAssignments(id) { state.listedFor = id; return state.history ?? []; },
  };
}

async function startOffice(repo, sent = []) {
  const dispatchService = createDispatchService({ transaction: (w) => w({}), repository: () => repo, notifier: () => fakeNotify(sent) });
  const server = createApp({ sessionService, dispatchService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/office/requests`;
  const call = async (path, { method = 'GET', token = tokens.MANAGER, body } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('Văn phòng: xem thợ phù hợp và gán thợ (MANAGER); thợ không đủ điều kiện bị chặn kèm lý do', async () => {
  const sent = [];
  const repo = officeRepo();
  const { server, call } = await startOffice(repo, sent);
  try {
    assert.equal((await call('/9/candidates', { token: tokens.TECH })).status, 403);
    // Nhân viên văn phòng không điều phối.
    assert.equal((await call('/9/candidates', { token: tokens.STAFF })).status, 403);
    assert.equal((await call('/9/assign', { method: 'POST', token: tokens.STAFF, body: { technician_id: 54 } })).status, 403);
    assert.equal(repo.state.assignments.length, 0);
    const list = await call('/9/candidates');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.candidates.map((c) => [c.technician_id, c.eligible]), [[54, true], [55, false], [56, false]]);
    assert.equal('last_assigned_at' in list.body.data.candidates[0], false);
    assert.equal((await call('/999/candidates')).status, 404);

    const bad = await call('/9/assign', { method: 'POST', body: { technician_id: 56 } });
    assert.equal(bad.status, 409);
    assert.equal(bad.body.code, 'TECHNICIAN_NOT_ELIGIBLE');
    assert.deepEqual(bad.body.errors, [{ field: 'technician_id', message: 'SPECIALTY_MISMATCH' }]);
    assert.equal((await call('/9/assign', { method: 'POST', body: { technician_id: 999 } })).body.code, 'TECHNICIAN_NOT_FOUND');
    assert.equal((await call('/9/assign', { method: 'POST', body: {} })).status, 400);

    // Thợ 55 từng từ chối đơn nhưng văn phòng vẫn gán được.
    const ok = await call('/9/assign', { method: 'POST', body: { technician_id: 55 } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.data, { request_id: 9, request_status: 'ASSIGNED', assignment_id: 88, technician_id: 55, assignment_source: 'MANAGER', reassigned: false });
    const a = repo.state.assignments[0];
    assert.deepEqual([a.technicianId, a.assignedBy, a.source, a.from], ['55', '30', 'MANAGER', 'RECEIVED']);
    // Không gửi reason -> giữ lý do / ghi chú mặc định, không có office_note.
    assert.deepEqual([a.reason, a.note, a.officeNote], ['Văn phòng phân công thợ', 'Văn phòng phân công', undefined]);
    assert.deepEqual(sent, [['users', '55', 'JOB_ASSIGNED'], ['customer', '9', 'TECH_ASSIGNED']]);
  } finally { server.close(); }
});

test('Văn phòng: đổi thợ khi thợ cũ chưa xuất phát; đã xuất phát / trùng thợ / sai trạng thái bị chặn', async () => {
  const sent = [];
  const repo = officeRepo({ status: 'ASSIGNED', active: { assignment_id: 5, technician_id: '56', travel_started_at: null, visit: { visit_status: 'SCHEDULED' } } });
  const { server, call } = await startOffice(repo, sent);
  try {
    // reason dài quá 500 ký tự / trường lạ -> 400, chưa đổi gì.
    assert.equal((await call('/9/assign', { method: 'POST', body: { technician_id: 54, reason: 'x'.repeat(501) } })).status, 400);
    assert.equal(repo.state.ended.length, 0);
    const ok = await call('/9/assign', { method: 'POST', body: { technician_id: 54, reason: '  Thợ cũ báo ốm <script>alert(1)</script> ' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.reassigned, true);
    // Lý do (đã lọc thẻ) chỉ lưu vào office_note của phân công mới; end_reason của phân công cũ (thợ cũ xem),
    // reason (timeline khách xem) và note (thợ mới xem) giữ câu mặc định, không chứa chữ văn phòng nhập.
    assert.deepEqual(repo.state.ended, [[5, 'Văn phòng đổi thợ']]);
    const created = repo.state.assignments[0];
    assert.equal(created.from, 'ASSIGNED');
    assert.equal(created.officeNote, 'Thợ cũ báo ốm');
    assert.deepEqual([created.reason, created.note], ['Văn phòng phân công thợ', 'Văn phòng phân công']);
    assert.deepEqual(sent[0], ['users', '56', 'JOB_REASSIGNED']);
  } finally { server.close(); }

  const cases = [
    [{ assignment_id: 5, technician_id: '54', travel_started_at: null, visit: { visit_status: 'SCHEDULED' } }, 'ASSIGNED', 'ALREADY_ASSIGNED'],
    [{ assignment_id: 5, technician_id: '56', travel_started_at: new Date(), visit: { visit_status: 'SCHEDULED' } }, 'ASSIGNED', 'CANNOT_REASSIGN'],
    [null, 'IN_PROGRESS', 'INVALID_REQUEST_STATE'],
  ];
  for (const [active, status, code] of cases) {
    const { server: s, call: c } = await startOffice(officeRepo({ status, active }));
    try {
      const r = await c('/9/assign', { method: 'POST', body: { technician_id: 54 } });
      assert.deepEqual([r.status, r.body.code], [409, code]);
    } finally { s.close(); }
  }
});

test('Văn phòng: lịch sử phân công của đơn (kèm office_note) chỉ cho người điều phối; đơn không có -> 404', async () => {
  const repo = officeRepo({ status: 'ASSIGNED' });
  // Dòng thô như dispatch.repository.listAssignments trả (BIGINT dạng chuỗi, thời gian UTC không múi giờ), đã xếp cũ trước.
  repo.state.history = [
    {
      assignment_id: '5', visit_id: '70', visit_number: 1, technician_id: '56', technician_name: 'Thợ 56', employee_code: 'T56',
      assignment_role: 'LEAD', assignment_status: 'CANCELLED', assignment_source: 'SELF_ACCEPT', assigned_by_id: '56', assigned_by_name: 'Thợ 56',
      assigned_at: '2026-12-01 02:00:00', ended_at: '2026-12-01 03:00:00', end_reason: 'Văn phòng đổi thợ', office_note: null,
    },
    {
      assignment_id: '88', visit_id: '70', visit_number: 1, technician_id: '54', technician_name: 'Thợ 54', employee_code: 'T54',
      assignment_role: 'LEAD', assignment_status: 'ACTIVE', assignment_source: 'MANAGER', assigned_by_id: '30', assigned_by_name: 'Quản lý',
      assigned_at: '2026-12-01 03:00:00', ended_at: null, end_reason: null, office_note: 'Thợ cũ báo ốm',
    },
  ];
  const { server, call } = await startOffice(repo);
  try {
    // Thợ và nhân viên văn phòng không có request.manage -> 403, không đọc repo.
    assert.equal((await call('/9/assignments', { token: tokens.TECH })).status, 403);
    assert.equal((await call('/9/assignments', { token: tokens.STAFF })).status, 403);
    assert.equal(repo.state.listedFor, undefined);
    assert.equal((await call('/abc/assignments')).status, 400);
    const missing = await call('/999/assignments');
    assert.deepEqual([missing.status, missing.body.code], [404, 'REQUEST_NOT_FOUND']);

    const ok = await call('/9/assignments');
    assert.deepEqual([ok.status, ok.body.code], [200, 'ASSIGNMENTS_RETRIEVED']);
    assert.equal(repo.state.listedFor, '9');
    assert.deepEqual(ok.body.data.items, [
      {
        assignment_id: 5, visit_id: 70, visit_number: 1, technician_id: 56, technician_name: 'Thợ 56', employee_code: 'T56',
        assignment_role: 'LEAD', assignment_status: 'CANCELLED', assignment_source: 'SELF_ACCEPT', assigned_by_id: 56, assigned_by_name: 'Thợ 56',
        assigned_at: '2026-12-01T02:00:00.000Z', ended_at: '2026-12-01T03:00:00.000Z', end_reason: 'Văn phòng đổi thợ', office_note: null,
      },
      {
        assignment_id: 88, visit_id: 70, visit_number: 1, technician_id: 54, technician_name: 'Thợ 54', employee_code: 'T54',
        assignment_role: 'LEAD', assignment_status: 'ACTIVE', assignment_source: 'MANAGER', assigned_by_id: 30, assigned_by_name: 'Quản lý',
        assigned_at: '2026-12-01T03:00:00.000Z', ended_at: null, end_reason: null, office_note: 'Thợ cũ báo ốm',
      },
    ]);
  } finally { server.close(); }
});

test('Thợ bật / tắt nhận việc; đang tắt thì không tự nhận đơn được', async () => {
  const profile = { work_area: 'Cầu Giấy', is_accepting_jobs: true };
  const repo = {
    async findWorkArea() { return profile; },
    async listOwnSpecialties() { return []; },
    async updateAvailability(_id, v) { profile.is_accepting_jobs = v; return 1; },
    async countActiveJobs() { return 0; },
    async acceptOpenRequest() { throw new Error('không được gọi khi đang tắt nhận việc'); },
  };
  const service = createTechnicianJobsService({ dispatch: noopDispatch, transaction: (w) => w({}), repository: () => repo, notifier: noopNotifier });
  // Chưa gán chuyên môn -> nhận mọi loại đơn.
  assert.deepEqual(await service.getWorkArea('54'), { work_area: 'Cầu Giấy', is_accepting_jobs: true, specialties: [], accepts_all_categories: true });
  assert.deepEqual(await service.updateAvailability('54', { is_accepting_jobs: false }), { is_accepting_jobs: false });
  await assert.rejects(service.updateAvailability('54', { is_accepting_jobs: 'no' }), (e) => e.status === 400);
  await assert.rejects(service.acceptOpenRequest('54', '9'), (e) => e.status === 409 && e.code === 'NOT_ACCEPTING_JOBS');
});

test('Thợ tự nhận đơn: khóa đơn trước khóa thợ; chặn đơn đã từ chối / trả và đơn trùng giờ', async () => {
  const order = [];
  let blockers = { declined: true, timeConflict: false };
  const repo = {
    async lockOpenRequest() { order.push('request'); },
    async lockTechnicianForAccept() { order.push('technician'); },
    async countActiveJobs() { return 0; },
    async findWorkArea() { return { is_accepting_jobs: true }; },
    async listOwnSpecialties() { return []; },
    async acceptBlockers() { order.push('blockers'); return blockers; },
    async acceptOpenRequest() { throw new Error('không được tạo phân công khi bị chặn'); },
  };
  const service = createTechnicianJobsService({ dispatch: noopDispatch, transaction: (w) => w({}), repository: () => repo, notifier: noopNotifier });
  await assert.rejects(service.acceptOpenRequest('54', '9'), (e) => e.status === 409 && e.code === 'REQUEST_DECLINED');
  assert.deepEqual(order, ['request', 'technician', 'blockers']);
  blockers = { declined: false, timeConflict: true };
  await assert.rejects(service.acceptOpenRequest('54', '9'), (e) => e.status === 409 && e.code === 'TIME_CONFLICT');
  blockers = { declined: false, timeConflict: false, noShift: true };
  await assert.rejects(service.acceptOpenRequest('54', '9'), (e) => e.status === 409 && e.code === 'NO_SHIFT');
  blockers = { noLocation: true };
  await assert.rejects(service.acceptOpenRequest('54', '9'), (e) => e.status === 409 && e.code === 'NO_LOCATION');
  blockers = { tooFar: true };
  await assert.rejects(service.acceptOpenRequest('54', '9'), (e) => e.status === 409 && e.code === 'TOO_FAR');
});

test('Dispatch: eligibility khóa theo thợ trước khi tính trùng giờ; tự gán bỏ qua thợ trùng giờ phát hiện sau khi khóa', async () => {
  const order = [];
  const repo = { ...fakeRepo({ rows: [row(1)] }) };
  repo.lockTechnician = async () => { order.push('lock'); };
  repo.candidateRows = async () => { order.push('rows'); return [row(1)]; };
  await createDispatchOps({ repo, notify: fakeNotify([]) }).eligibility('9', 1);
  assert.deepEqual(order, ['lock', 'rows']);

  // Lần đọc đầu thợ 1 rảnh; sau khi khóa thì đã có việc trùng giờ -> gán thợ 2.
  let reads = 0;
  const auto = fakeRepo({ rows: [] });
  auto.candidateRows = async () => (reads++ === 0 ? [row(1, { rating_avg: 5 }), row(2)] : [row(1, { time_conflict: true }), row(2)]);
  const result = await createDispatchOps({ repo: auto, notify: fakeNotify([]) }).autoAssign('9', { actorId: '57' });
  assert.equal(result.technician_id, 2);
});

test('Dispatch: khách đổi giờ khi đã có thợ -> thợ rảnh ở giờ mới thì giữ; trùng lịch thì trả đơn và tự gán thợ khác', async () => {
  const current = { assignment_id: 5, technician_id: 1, travel_started_at: null, visit: { visit_status: 'SCHEDULED' } };
  const build = (rows) => {
    const repo = { ...fakeRepo({ rows }), ended: [], reopened: [] };
    repo.findActiveAssignment = async () => current;
    repo.findActiveTeam = async () => [{ ...current, assignment_role: 'LEAD' }];
    repo.endAssignment = async (id, reason) => { repo.ended.push([id, reason]); };
    repo.reopen = async (id, opts) => { repo.reopened.push([id, opts.changedBy]); return true; };
    const sent = [];
    return { repo, sent, ops: createDispatchOps({ repo, notify: fakeNotify(sent) }) };
  };

  const free = build([row(1), row(2)]);
  assert.deepEqual(await free.ops.afterReschedule(9, { actorId: 10, timeText: '08:00 14/11/2026' }), { kept: true, reassigned: false });
  assert.equal(free.repo.ended.length, 0);
  assert.deepEqual(free.sent[0], ['users', '1', 'JOB_RESCHEDULED'], 'báo thợ giờ mới');

  const clash = build([row(1, { time_conflict: true }), row(2)]);
  assert.deepEqual(await clash.ops.afterReschedule(9, { actorId: 10, timeText: '08:00 14/11/2026' }), { kept: false, reassigned: true });
  assert.deepEqual(clash.repo.ended, [[5, 'Khách đổi giờ hẹn, thợ trùng lịch']]);
  assert.deepEqual(clash.repo.reopened, [[9, 10]]);
  assert.equal(clash.repo.calls.assignments[0].technicianId, 2, 'gán thợ khác không trùng lịch');
});

// ---- Đội thợ: thợ chính + thợ phụ theo danh mục ----
// Dòng ứng viên phủ một số danh mục (chuỗi id như pg trả về); đơn có danh mục 1, 2, 3.
const teamRow = (id, covered, extra = {}) => row(id, {
  specialty_ok: covered.length === 3, covered_category_ids: covered, request_category_ids: ['1', '2', '3'], ...extra,
});
const planOf = (rows) => planTeam(rankCandidates(rows), ['1', '2', '3']);
const membersOf = (plan) => plan.members.map((m) => [m.candidate.technician_id, m.category_ids]);

test('Đội thợ: 1 thợ phủ đủ được ưu tiên; không có thì đội ít người nhất (2+1 trước 1+1+1), điểm cao hơn thắng', () => {
  assert.deepEqual(membersOf(planOf([teamRow(1, ['1', '2']), teamRow(9, ['1', '2', '3'], { active_jobs: 2 })])), [[9, ['1', '2', '3']]]);
  // {1,5} và {1,2} đều 2 người; thợ 5 nhiều sao hơn thợ 2. Thợ phủ nhiều danh mục nhất làm thợ chính.
  const plan = planOf([teamRow(2, ['3'], { rating_avg: 1 }), teamRow(3, ['1']), teamRow(4, ['2']), teamRow(1, ['1', '2']), teamRow(5, ['3'], { rating_avg: 5 })]);
  assert.deepEqual(membersOf(plan), [[1, ['1', '2']], [5, ['3']]]);
  assert.deepEqual(plan.missing_category_ids, []);
  // Chỉ có thợ 1 danh mục -> 1+1+1.
  assert.equal(planOf([teamRow(1, ['1']), teamRow(2, ['2']), teamRow(3, ['3'])]).members.length, 3);
});

test('Đội thợ: thợ không hợp lệ bị loại; danh mục không ai phủ được thì báo thiếu; không ai phủ gì thì null', () => {
  const plan = planOf([teamRow(1, ['1'], { time_conflict: true }), teamRow(2, ['1']), teamRow(3, ['2'], { declined: true }), teamRow(4, ['2'])]);
  assert.deepEqual(membersOf(plan), [[2, ['1']], [4, ['2']]]);
  assert.deepEqual(plan.missing_category_ids, ['3']);
  assert.equal(planOf([teamRow(1, []), teamRow(2, ['1'], { accepting: false })]), null);
  const c = rankCandidates([teamRow(1, ['1'])])[0];
  assert.deepEqual([c.eligible, c.team_eligible, c.reasons], [false, true, [INELIGIBLE.SPECIALTY_MISMATCH]]);
});

// Repository giả cho tự gán cả đội.
function teamRepo(rows, counts = {}) {
  const repo = fakeRepo({ rows, counts });
  repo.calls.supports = [];
  repo.addSupport = async (a) => { repo.calls.supports.push(a); return 100 + repo.calls.supports.length; };
  repo.dispatcherIds = async () => ['30'];
  return repo;
}

test('Tự gán: không ai phủ đủ -> gán thợ chính + thợ phụ, khóa theo id tăng dần, chỉ báo khách 1 lần', async () => {
  const sent = [];
  const repo = teamRepo([teamRow(7, ['1', '2']), teamRow(3, ['3'])]);
  const result = await createDispatchOps({ repo, notify: fakeNotify(sent) }).autoAssign('9', { actorId: '57' });
  assert.deepEqual(result, {
    assigned: true, opened_to_market: false, technician_id: 7, assignment_id: 77, preferred: false,
    supports: [{ technician_id: 3, assignment_id: 101, category_ids: [3] }],
  });
  assert.deepEqual(repo.calls.locks, [3, 7]);
  assert.equal(repo.calls.assignments[0].technicianId, 7);
  const s = repo.calls.supports[0];
  assert.deepEqual([s.technicianId, s.assignedBy, s.source, s.categoryIds], [3, 3, 'SYSTEM', ['3']]);
  assert.deepEqual(sent, [['users', '7', 'JOB_ASSIGNED'], ['customer', '9', 'TECH_ASSIGNED'], ['users', '3', 'JOB_ASSIGNED']]);
});

test('Tự gán: thợ phụ vừa đủ việc sau khi khóa -> chọn lại; thiếu danh mục -> vẫn gán phần phủ được và báo điều phối', async () => {
  const repo = teamRepo([teamRow(1, ['1', '2']), teamRow(2, ['3'], { rating_avg: 5 }), teamRow(4, ['3'])], { 2: 3 });
  const result = await createDispatchOps({ repo, notify: fakeNotify([]) }).autoAssign('9', { actorId: '57' });
  assert.deepEqual(result.supports.map((x) => x.technician_id), [4]);

  const partial = teamRepo([teamRow(1, ['1']), teamRow(2, ['2'])]);
  const notices = [];
  const r = await createDispatchOps({ repo: partial, notify: fakeNotify(notices) }).autoAssign('9', { actorId: '57' });
  assert.deepEqual([r.technician_id, r.supports.length, r.missing_category_ids], [1, 1, [3]]);
  assert.deepEqual(notices.at(-1), ['users', '30', 'REQUEST_NEEDS_DISPATCH']);
});

test('Đổi giờ: thợ phụ trùng lịch thì bị gỡ và tìm thợ phụ khác; thợ chính giữ nguyên', async () => {
  const lead = { assignment_id: 5, technician_id: 1, assignment_role: 'LEAD', travel_started_at: null, visit: { visit_status: 'SCHEDULED' } };
  const support = { assignment_id: 6, technician_id: 2, assignment_role: 'SUPPORT', support_category_ids: ['3'], visit: { visit_status: 'SCHEDULED' } };
  const repo = teamRepo([teamRow(1, ['1', '2']), teamRow(2, ['3'], { time_conflict: true }), teamRow(4, ['3'])]);
  repo.ended = [];
  repo.findActiveAssignment = async () => lead;
  repo.findActiveTeam = async () => (repo.ended.length ? [lead] : [lead, support]);
  repo.endAssignment = async (id, reason) => { repo.ended.push([id, reason]); };
  const sent = [];
  const result = await createDispatchOps({ repo, notify: fakeNotify(sent) }).afterReschedule(9, { actorId: 10, timeText: '08:00 14/11/2026' });
  assert.deepEqual(result, { kept: true, reassigned: false });
  assert.deepEqual(repo.ended, [[6, 'Khách đổi giờ hẹn, thợ phụ trùng lịch']]);
  assert.deepEqual(repo.calls.supports.map((s) => [s.technicianId, s.categoryIds]), [[4, ['3']]]);
  assert.deepEqual(sent.map((x) => `${x[1]}:${x[2]}`), ['2:JOB_REASSIGNED', '1:JOB_RESCHEDULED', '4:JOB_ASSIGNED']);
});

test('Văn phòng: thêm / gỡ thợ phụ; chặn khi chưa có thợ chính, trùng đội, sai chuyên môn', async () => {
  const lead = { assignment_id: 5, technician_id: '54', assignment_role: 'LEAD', travel_started_at: null, visit: { visit_status: 'SCHEDULED' } };
  const rows = [teamRow(54, ['1', '2']), teamRow(60, ['2', '3']), teamRow(61, []), teamRow(62, ['3'])];
  const repo = officeRepo({ status: 'ASSIGNED', active: lead, rows });
  const team = [lead];
  repo.findActiveTeam = async () => team;
  repo.dispatcherIds = async () => ['30'];
  repo.endAssignment = async (id, reason) => {
    repo.state.ended.push([id, reason]);
    team.splice(team.findIndex((a) => a.assignment_id === id), 1);
  };
  repo.addSupport = async (a) => {
    team.push({ assignment_id: 90, technician_id: a.technicianId, assignment_role: 'SUPPORT', support_category_ids: a.categoryIds });
    return 90;
  };
  const sent = [];
  const { server, call } = await startOffice(repo, sent);
  try {
    assert.equal((await call('/9/support-technicians', { method: 'POST', token: tokens.STAFF, body: { technician_id: 60 } })).status, 403);
    const bad = await call('/9/support-technicians', { method: 'POST', body: { technician_id: 61 } });
    assert.deepEqual([bad.status, bad.body.code], [409, 'TECHNICIAN_NOT_ELIGIBLE']);
    const outside = await call('/9/support-technicians', { method: 'POST', body: { technician_id: 60, category_ids: [1] } });
    assert.deepEqual([outside.status, outside.body.code], [409, 'TECHNICIAN_NOT_ELIGIBLE']);
    assert.equal((await call('/9/support-technicians', { method: 'POST', body: { technician_id: 54 } })).body.code, 'ALREADY_ASSIGNED');

    // Không truyền category_ids -> phần thợ chính chưa phủ (danh mục 3).
    const ok = await call('/9/support-technicians', { method: 'POST', body: { technician_id: 60 } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.data, { request_id: 9, role: 'SUPPORT', technician_id: 60, assignment_id: 90, category_ids: [3] });
    assert.deepEqual(sent.at(-1), ['users', '60', 'JOB_ASSIGNED']);

    assert.equal((await call('/9/support-technicians/54', { method: 'DELETE' })).body.code, 'SUPPORT_NOT_FOUND');
    const removed = await call('/9/support-technicians/60', { method: 'DELETE' });
    assert.deepEqual([removed.status, removed.body.data.removed], [200, true]);
    assert.deepEqual(repo.state.ended.at(-1), [90, 'Văn phòng gỡ thợ phụ']);
    assert.ok(sent.some((s) => s[1] === '60' && s[2] === 'JOB_REASSIGNED'));
    // Phần hở (danh mục 3) được bù bằng thợ khác; thợ vừa gỡ (60) không bị chọn lại.
    assert.deepEqual(removed.body.data.replacements.map((r) => [r.technician_id, r.category_ids]), [[62, [3]]]);
    assert.deepEqual(sent.at(-1), ['users', '62', 'JOB_ASSIGNED']);
  } finally { server.close(); }

  // Đơn chưa có thợ chính.
  const { server: s2, call: c2 } = await startOffice(officeRepo({ status: 'RECEIVED', rows }));
  try {
    assert.equal((await c2('/9/support-technicians', { method: 'POST', body: { technician_id: 60 } })).body.code, 'INVALID_REQUEST_STATE');
  } finally { s2.close(); }
});

test('Văn phòng gán thợ chính chỉ phủ một phần danh mục -> tự bù thợ phụ cho phần còn hở', async () => {
  const rows = [teamRow(54, ['1', '2']), teamRow(62, ['3'])];
  const repo = officeRepo({ status: 'RECEIVED', rows });
  const team = [];
  repo.findActiveTeam = async () => team;
  repo.dispatcherIds = async () => ['30'];
  repo.createAssignment = async (a) => {
    repo.state.assignments.push(a); repo.state.status = 'ASSIGNED';
    team.push({ assignment_id: 88, technician_id: a.technicianId, assignment_role: 'LEAD', visit: { visit_status: 'SCHEDULED' } });
    return 88;
  };
  repo.addSupport = async (a) => { team.push({ assignment_id: 91, technician_id: a.technicianId, assignment_role: 'SUPPORT', support_category_ids: a.categoryIds }); return 91; };
  const sent = [];
  const { server, call } = await startOffice(repo, sent);
  try {
    const ok = await call('/9/assign', { method: 'POST', body: { technician_id: 54 } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.data.supports, [{ technician_id: 62, assignment_id: 91, category_ids: [3] }]);
    assert.deepEqual(sent.map((s) => `${s[1]}:${s[2]}`), ['54:JOB_ASSIGNED', '9:TECH_ASSIGNED', '62:JOB_ASSIGNED']);
  } finally { server.close(); }
});

test('Văn phòng gán cả đội 1 lần (assign-team): kiểm tra hết rồi mới gán, không tự bù khi đã chọn thợ phụ', async () => {
  // Đơn có danh mục 1, 2, 3. Thợ 54 phủ 1-2, 60 phủ 2-3, 62 phủ 3, 61 không phủ gì, 63 đang trùng giờ.
  const rows = [teamRow(54, ['1', '2']), teamRow(60, ['2', '3']), teamRow(61, []), teamRow(62, ['3']), teamRow(63, ['3'], { time_conflict: true })];
  const setup = (status = 'RECEIVED') => {
    const repo = officeRepo({ status, rows });
    const team = [];
    repo.findActiveTeam = async () => team;
    repo.dispatcherIds = async () => ['30'];
    repo.locks = [];
    repo.lockTechnician = async (id) => { repo.locks.push(String(id)); };
    repo.createAssignment = async (a) => {
      repo.state.assignments.push(a); repo.state.status = 'ASSIGNED';
      team.push({ assignment_id: 88, technician_id: a.technicianId, assignment_role: 'LEAD', visit: { visit_status: 'SCHEDULED' } });
      return 88;
    };
    repo.supports = [];
    repo.addSupport = async (a) => {
      repo.supports.push(a);
      team.push({ assignment_id: 90 + repo.supports.length, technician_id: a.technicianId, assignment_role: 'SUPPORT', support_category_ids: a.categoryIds });
      return 90 + repo.supports.length;
    };
    return repo;
  };

  const repo = setup();
  const sent = [];
  const { server, call } = await startOffice(repo, sent);
  const assignTeam = (body, token) => call('/9/assign-team', { method: 'POST', body, token });
  try {
    assert.equal((await assignTeam({ lead_technician_id: 54 }, tokens.STAFF)).status, 403, 'cần quyền điều phối');
    // Trùng thợ / trường lạ -> 400.
    assert.equal((await assignTeam({ lead_technician_id: 54, supports: [{ technician_id: 54 }] })).status, 400);
    assert.equal((await assignTeam({ lead_technician_id: 54, supports: [{ technician_id: 62 }, { technician_id: '62' }] })).status, 400);
    assert.equal((await assignTeam({ technician_id: 54 })).status, 400);
    // Một thợ phụ không hợp lệ -> không gán ai cả.
    const conflict = await assignTeam({ lead_technician_id: 54, supports: [{ technician_id: 63 }] });
    assert.deepEqual([conflict.status, conflict.body.code, conflict.body.errors[0].field], [409, 'TECHNICIAN_NOT_ELIGIBLE', 'supports.0.technician_id']);
    const none = await assignTeam({ lead_technician_id: 54, supports: [{ technician_id: 61 }] });
    assert.equal(none.body.code, 'TECHNICIAN_NOT_ELIGIBLE');
    const outside = await assignTeam({ lead_technician_id: 54, supports: [{ technician_id: 62, category_ids: [1] }] });
    assert.deepEqual([outside.body.code, outside.body.errors[0].field], ['TECHNICIAN_NOT_ELIGIBLE', 'supports.0.category_ids']);
    assert.equal((await assignTeam({ lead_technician_id: 999 })).body.code, 'TECHNICIAN_NOT_FOUND');
    assert.deepEqual([repo.state.assignments.length, repo.supports.length], [0, 0]);

    // Hợp lệ: 54 chính (1-2), 60 phụ tự lấy phần còn hở (3); khóa thợ theo id tăng dần.
    repo.locks.length = 0;
    const ok = await assignTeam({ lead_technician_id: '54', supports: [{ technician_id: 60 }], note: 'Mang thêm thang' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.code, 'TEAM_ASSIGNED');
    assert.deepEqual(ok.body.data, {
      request_id: 9, request_status: 'ASSIGNED', assignment_id: 88, technician_id: 54, assignment_source: 'MANAGER',
      supports: [{ technician_id: 60, assignment_id: 91, category_ids: [3] }], missing_category_ids: [],
    });
    assert.deepEqual(repo.locks.slice(0, 2), ['54', '60']);
    assert.equal(repo.state.assignments[0].note, 'Mang thêm thang');
    assert.deepEqual([repo.supports[0].source, repo.supports[0].assignedBy], ['MANAGER', '30']);
    assert.deepEqual(sent.map((s) => `${s[1]}:${s[2]}`), ['54:JOB_ASSIGNED', '9:TECH_ASSIGNED', '60:JOB_ASSIGNED']);
    // Đơn đã có đội -> không gán lại bằng assign-team.
    assert.equal((await assignTeam({ lead_technician_id: 62 })).body.code, 'INVALID_REQUEST_STATE');
  } finally { server.close(); }

  // Chọn thợ phụ không phủ hết: không tự bù, báo thiếu. Chỉ chọn thợ chính: tự bù như /assign.
  const partial = setup();
  const s2 = await startOffice(partial);
  try {
    const r = await s2.call('/9/assign-team', { method: 'POST', body: { lead_technician_id: 62, supports: [{ technician_id: 54, category_ids: [1] }] } });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.data.supports.length, r.body.data.missing_category_ids], [1, [2]]);
  } finally { s2.server.close(); }
  const leadOnly = setup();
  const s3 = await startOffice(leadOnly);
  try {
    const r = await s3.call('/9/assign-team', { method: 'POST', body: { lead_technician_id: 54 } });
    assert.deepEqual([r.status, r.body.data.supports.map((s) => s.category_ids), r.body.data.missing_category_ids], [200, [[3]], []]);
  } finally { s3.server.close(); }
});

test('Ca làm: thợ không có ca chứa giờ bắt đầu hẹn thì không được bắn đơn, văn phòng không bỏ qua được; đơn mở ẩn theo ca', async () => {
  // Chấm điểm: NO_SHIFT chặn cả làm một mình lẫn vào đội; thợ có ca xếp trước.
  const ranked = rankCandidates([row(1, { on_shift: false, rating_avg: 5 }), row(2, { on_shift: true })]);
  assert.deepEqual(ranked.map((c) => c.technician_id), [2, 1]);
  const noShift = ranked[1];
  assert.deepEqual([noShift.eligible, noShift.team_eligible, noShift.reasons], [false, false, [INELIGIBLE.NO_SHIFT]]);

  // Tự gán: không ai có ca -> mở cho thợ tự nhận nhưng không báo thợ không có ca.
  const sent = [];
  const auto = await createDispatchOps({ repo: fakeRepo({ rows: [row(1, { on_shift: false })] }), notify: fakeNotify(sent) }).autoAssign('9', { actorId: '57' });
  assert.deepEqual(auto, { assigned: false, opened_to_market: true });
  assert.deepEqual(sent.filter((s) => s[2] === 'NEW_OPEN_REQUEST'), [['users', '', 'NEW_OPEN_REQUEST']], 'không báo ai');

  // Văn phòng gán tay thợ không có ca -> 409 kèm lý do NO_SHIFT.
  const { server, call } = await startOffice(officeRepo({ rows: [row(54, { on_shift: false })] }));
  try {
    const r = await call('/9/assign', { method: 'POST', body: { technician_id: 54 } });
    assert.deepEqual([r.status, r.body.code, r.body.errors[0].message], [409, 'TECHNICIAN_NOT_ELIGIBLE', 'NO_SHIFT']);
  } finally { server.close(); }

  // Đơn mở: chỉ hiện đơn có giờ bắt đầu trong ca AVAILABLE của thợ; đơn chưa có giờ hẹn vẫn hiện.
  const at = (h) => new Date(Date.UTC(2030, 0, 1, h));
  const open = (id, time) => ({ request_id: id, request_code: `R${id}`, request_status: 'RECEIVED', service_address_snapshot: 'A', preferred_time: time, items: [] });
  const repo = {
    async listOpenRequests() { return [open('1', at(2)), open('2', at(9)), open('3', at(8)), open('4', null)]; },
    async technicianCategoryIds() { return []; },
    async listAvailableShifts(t) { return String(t) === '54' ? [{ starts_at: at(1), ends_at: at(5) }] : []; },
  };
  const svc = createTechnicianJobsService({ dispatch: noopDispatch, transaction: (w) => w({}), repository: () => repo, notifier: noopNotifier });
  // 02:00 trong ca 01-05; 09:00 ngoài ca; 05:00 (đúng giờ kết thúc ca) không tính; 08:00 ngoài ca.
  assert.deepEqual((await svc.listOpenRequests('54')).items.map((r) => r.request_code), ['R1', 'R4']);
  assert.deepEqual((await svc.listOpenRequests('55')).items.map((r) => r.request_code), ['R4']);
});

test('Bán kính 20 km: tự gán không báo thợ xa (vẫn báo thợ chưa có vị trí); văn phòng gán tay bị chặn; đơn mở ẩn đơn xa', async () => {
  const far = { ...HOME, tech_lat: '21.2095', tech_lng: '105.8542' };
  // Tự gán: không ai đủ điều kiện -> mở đơn, chỉ báo thợ chưa có vị trí (1), không báo thợ xa (2).
  const sent = [];
  const auto = await createDispatchOps({ repo: fakeRepo({ rows: [row(1, HOME), row(2, far)] }), notify: fakeNotify(sent) }).autoAssign('9', { actorId: '57' });
  assert.deepEqual(auto, { assigned: false, opened_to_market: true });
  assert.deepEqual(sent.filter((s) => s[2] === 'NEW_OPEN_REQUEST'), [['users', '1', 'NEW_OPEN_REQUEST']]);

  // Văn phòng gán tay: 409 kèm lý do, không bỏ qua được.
  for (const [extra, reason] of [[far, 'TOO_FAR'], [HOME, 'NO_LOCATION']]) {
    const { server, call } = await startOffice(officeRepo({ rows: [row(54, extra)] }));
    try {
      const r = await call('/9/assign', { method: 'POST', body: { technician_id: 54 } });
      assert.deepEqual([r.status, r.body.code, r.body.errors[0].message], [409, 'TECHNICIAN_NOT_ELIGIBLE', reason]);
    } finally { server.close(); }
  }

  // Đơn mở: thợ có vị trí mới -> ẩn đơn xa hơn 20 km (đơn không tọa độ vẫn hiện); vị trí cũ / không có -> hiện hết.
  const open = (id, lat) => ({ request_id: id, request_code: `R${id}`, request_status: 'RECEIVED', service_address_snapshot: 'A',
    preferred_time: null, items: [], service_latitude: lat, service_longitude: lat && '105.8542' });
  let loc = { latitude: '21.0285', longitude: '105.8542', age_s: 60 };
  const repo = {
    async listOpenRequests() { return [open('1', '21.0465'), open('2', '21.2095'), open('3', null)]; },
    async technicianCategoryIds() { return []; },
    async findTechnicianLocation() { return loc; },
  };
  const svc = createTechnicianJobsService({ dispatch: noopDispatch, transaction: (w) => w({}), repository: () => repo, notifier: noopNotifier });
  assert.deepEqual((await svc.listOpenRequests('54')).items.map((r) => r.request_code), ['R1', 'R3']);
  loc = { ...loc, age_s: 30 * 60 };
  assert.deepEqual((await svc.listOpenRequests('54')).items.map((r) => r.request_code), ['R1', 'R2', 'R3']);
  loc = null;
  assert.deepEqual((await svc.listOpenRequests('54')).items.map((r) => r.request_code), ['R1', 'R2', 'R3']);
});
