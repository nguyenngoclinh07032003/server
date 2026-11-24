// Lượt tái khám (SUC-076 → 078): văn phòng xếp lượt đến mới sau khi thợ ghi cần tái khám; đổi giờ / đổi thợ.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createFollowUpVisitsService } from '../src/modules/follow-up-visits/follow-up-visits.service.js';
import { AppError } from '../src/shared/utils/app-error.js';

const ACCOUNTS = {
  MANAGER: { user_id: 2, username: 'manager01', role: { role_code: 'MANAGER' }, permissions: ['request.manage'] },
  STAFF: { user_id: 3, username: 'staff01', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.read.all'] },
};
const sessionService = {
  async authenticate(token) {
    if (!ACCOUNTS[token]) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    return ACCOUNTS[token];
  },
};

const NOW = new Date('2026-11-20T01:00:00Z');
const iso = (h) => new Date(NOW.getTime() + h * 3600_000).toISOString();

function fakeRepo() {
  const state = {
    request: { request_id: 11, request_code: 'REQ-11', request_status: 'IN_PROGRESS', preferred_time: new Date(NOW.getTime() - 3600_000), preferred_time_end: null },
    visits: [{ visit_id: 30, request_id: 11, visit_number: 1, visit_status: 'IN_PROGRESS', scheduled_start: new Date(NOW.getTime() - 3600_000),
      scheduled_end: new Date(NOW.getTime() + 3600_000), follow_up_reason: 'Chờ linh kiện', remaining_work: 'Thay bo mạch', extension_status: null }],
    assignments: [{ assignment_id: 50, visit_id: 30, technician_id: 40, assignment_status: 'ACTIVE', travel_started_at: new Date(NOW.getTime() - 7200_000) }],
    changes: [],
  };
  return {
    state,
    async findRequest(id) { return String(id) === '11' ? state.request : null; },
    async latestVisit() { return [...state.visits].sort((a, b) => b.visit_number - a.visit_number)[0] ?? null; },
    async activeAssignmentOfVisit(visitId) {
      return state.assignments.find((a) => a.visit_id === visitId && a.assignment_status === 'ACTIVE') ?? null;
    },
    async updateAssignment(id, f) { Object.assign(state.assignments.find((a) => a.assignment_id === id), f); },
    async endSupportsOfVisit() {},
    async insertAssignment(f) { const row = { assignment_id: 50 + state.assignments.length, travel_started_at: null, ...f }; state.assignments.push(row); return row; },
    async updateVisit(id, f) { Object.assign(state.visits.find((v) => v.visit_id === id), f); },
    async insertVisit(f) { const row = { visit_id: 30 + state.visits.length, ...f }; state.visits.push(row); return row; },
    async updateRequest(_id, f) { Object.assign(state.request, f); },
    async insertScheduleChange(f) { state.changes.push(f); },
  };
}

async function start(repo, ineligible = {}) {
  const sent = []; const eligibilityCalls = [];
  const followUpVisitsService = createFollowUpVisitsService({
    transaction: (w) => w({}), repository: () => repo, now: () => NOW,
    // Thợ 99 không tồn tại; ineligible: technician_id -> lý do.
    dispatch: () => ({ async eligibility(requestId, techId) {
      eligibilityCalls.push([String(requestId), String(techId), new Date(repo.state.request.preferred_time).toISOString()]);
      return String(techId) === '99' ? null : (ineligible[techId] ?? []);
    } }),
    notifier: () => ({
      async users(ids, n) { sent.push(['users', ids.join(','), n.type]); },
      async requestCustomer(_id, n) { sent.push(['customer', n.type]); },
    }),
    realtime: { leaveRequest(techId) { sent.push(['leave', String(techId)]); } },
  });
  const server = createApp({ sessionService, followUpVisitsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/office/requests`;
  const call = async (token, method, path, body) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call, sent, eligibilityCalls };
}

test('Xếp lịch tái khám: đóng lượt 1, tạo lượt 2 giao thợ cũ, cập nhật giờ hẹn đơn, ghi lịch sử; trạng thái đơn giữ nguyên', async () => {
  const repo = fakeRepo();
  const { server, call, sent, eligibilityCalls } = await start(repo);
  const body = { scheduled_start: iso(24), scheduled_end: iso(26) };
  try {
    assert.equal((await call('STAFF', 'POST', '/11/follow-up-visit', body)).status, 403, 'giao thợ cần request.manage');
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', { scheduled_start: iso(-1), scheduled_end: iso(1) })).status, 400, 'giờ đã qua');
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', { scheduled_start: iso(24), scheduled_end: iso(37) })).status, 400, 'quá 12 giờ');
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', { scheduled_start: iso(24) })).status, 400, 'thiếu giờ kết thúc');
    assert.equal((await call('MANAGER', 'POST', '/999/follow-up-visit', body)).status, 404);

    repo.state.request.request_status = 'DIAGNOSED_PENDING_QUOTATION';
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', body)).body.code, 'QUOTATION_PENDING');
    repo.state.request.request_status = 'PENDING_PAYMENT';
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', body)).body.code, 'INVALID_REQUEST_STATE');
    repo.state.request.request_status = 'IN_PROGRESS';
    repo.state.visits[0].extension_status = 'PENDING';
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', body)).body.code, 'EXTENSION_PENDING');
    repo.state.visits[0].extension_status = null;
    repo.state.visits[0].follow_up_reason = null;
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', body)).body.code, 'FOLLOW_UP_NOT_REQUESTED');
    repo.state.visits[0].follow_up_reason = 'Chờ linh kiện';

    const ok = await call('MANAGER', 'POST', '/11/follow-up-visit', { ...body, note: 'Mang bo mạch mới' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.code, 'FOLLOW_UP_SCHEDULED');
    assert.equal(ok.body.data.request_status, 'IN_PROGRESS');
    assert.deepEqual([ok.body.data.visit.visit_number, ok.body.data.visit.visit_status, ok.body.data.technician_id], [2, 'SCHEDULED', 40]);
    const [v1, v2] = repo.state.visits;
    assert.equal(v1.visit_status, 'WORK_COMPLETED');
    assert.equal(v2.remaining_work, 'Thay bo mạch');
    assert.equal(repo.state.assignments[0].assignment_status, 'ENDED');
    assert.equal(repo.state.assignments[1].visit_id, v2.visit_id);
    assert.equal(repo.state.assignments[1].assignment_source, 'MANAGER');
    assert.equal(repo.state.request.request_status, 'IN_PROGRESS');
    // Xét điều kiện thợ SAU khi đổi giờ hẹn của đơn sang giờ tái khám.
    assert.deepEqual(eligibilityCalls.at(-1), ['11', '40', body.scheduled_start]);
    assert.equal(repo.state.changes.length, 1);
    assert.deepEqual([repo.state.changes[0].old_start, repo.state.changes[0].new_start.toISOString()], [null, body.scheduled_start]);
    assert.ok(repo.state.changes[0].reason.includes('Chờ linh kiện'));
    assert.deepEqual(sent.map((s) => s.at(-1)), ['FOLLOW_UP_ASSIGNED', 'FOLLOW_UP_SCHEDULED']);

    // Lượt 1 đã đóng: không xếp lần nữa.
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', body)).body.code, 'FOLLOW_UP_NOT_REQUESTED');
  } finally { server.close(); }
});

test('Xếp lịch tái khám cho thợ khác: thợ cũ rời đơn; thợ không đủ điều kiện -> 409 kèm lý do; thợ không tồn tại -> 404', async () => {
  const repo = fakeRepo();
  const { server, call, sent } = await start(repo, { 41: ['TIME_CONFLICT'] });
  const body = { scheduled_start: iso(24), scheduled_end: iso(26) };
  try {
    const busy = await call('MANAGER', 'POST', '/11/follow-up-visit', { ...body, technician_id: 41 });
    assert.equal(busy.status, 409);
    assert.equal(busy.body.code, 'TECHNICIAN_NOT_ELIGIBLE');
    assert.equal(busy.body.errors[0].message, 'TIME_CONFLICT');
    // (Repo giả không rollback; reset lại lượt 1.)
    Object.assign(repo.state.visits[0], { visit_status: 'IN_PROGRESS' });
    Object.assign(repo.state.assignments[0], { assignment_status: 'ACTIVE' });
    repo.state.visits.splice(1); repo.state.assignments.splice(1);
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', { ...body, technician_id: 99 })).status, 404);
    Object.assign(repo.state.visits[0], { visit_status: 'IN_PROGRESS' });
    Object.assign(repo.state.assignments[0], { assignment_status: 'ACTIVE' });
    repo.state.visits.splice(1); repo.state.assignments.splice(1);
    sent.length = 0;

    const ok = await call('MANAGER', 'POST', '/11/follow-up-visit', { ...body, technician_id: 42 });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.technician_id, 42);
    assert.deepEqual(sent.slice(0, 2), [['leave', '40'], ['users', '40', 'JOB_REASSIGNED']]);
  } finally { server.close(); }
});

test('Đổi lịch tái khám (SUC-077): đổi giờ ghi lịch sử + báo khách; đổi thợ hủy phân công cũ; chặn khi thợ đã xuất phát', async () => {
  const repo = fakeRepo();
  const { server, call, sent } = await start(repo, { 40: ['NOT_ACCEPTING_JOBS'], 43: ['MAX_ACTIVE_JOBS'] });
  try {
    assert.equal((await call('MANAGER', 'PATCH', '/11/follow-up-visit', { scheduled_start: iso(30), reason: 'Khách bận' })).body.code, 'NO_SCHEDULED_FOLLOW_UP');
    // Xếp lượt 2 cho thợ 42.
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', { scheduled_start: iso(24), scheduled_end: iso(26), technician_id: 42 })).status, 201);
    const v2 = repo.state.visits[1];
    sent.length = 0;

    assert.equal((await call('MANAGER', 'PATCH', '/11/follow-up-visit', { scheduled_start: iso(30) })).status, 400, 'thiếu lý do');
    assert.equal((await call('MANAGER', 'PATCH', '/11/follow-up-visit', { reason: 'Không đổi gì' })).status, 400);
    assert.equal((await call('MANAGER', 'PATCH', '/11/follow-up-visit', { scheduled_start: iso(24), reason: 'Giữ nguyên giờ' })).status, 400, 'không có gì thay đổi');
    assert.equal((await call('MANAGER', 'PATCH', '/11/follow-up-visit', { scheduled_start: iso(27), reason: 'Khách bận' })).status, 400, 'bắt đầu sau giờ kết thúc');

    // Đổi giờ, giữ thợ (kể cả khi thợ đang tắt nhận việc: chỉ xét trùng giờ).
    repo.state.assignments.find((a) => a.technician_id === '42').technician_id = 40;
    const moved = await call('MANAGER', 'PATCH', '/11/follow-up-visit', { scheduled_start: iso(48), scheduled_end: iso(50), reason: 'Khách đi công tác' });
    assert.equal(moved.status, 200);
    assert.deepEqual([moved.body.data.time_changed, moved.body.data.technician_changed], [true, false]);
    assert.equal(v2.scheduled_start.toISOString(), iso(48));
    assert.equal(repo.state.request.preferred_time.toISOString(), iso(48));
    const change = repo.state.changes.at(-1);
    assert.deepEqual([change.old_start.toISOString(), change.new_start.toISOString(), change.reason], [iso(24), iso(48), 'Khách đi công tác']);
    assert.deepEqual(sent.map((s) => s.at(-1)), ['JOB_RESCHEDULED', 'FOLLOW_UP_RESCHEDULED']);

    // Đổi thợ: thợ mới phải đủ điều kiện; thợ cũ bị hủy phân công.
    assert.equal((await call('MANAGER', 'PATCH', '/11/follow-up-visit', { technician_id: 43, reason: 'Đổi thợ gần hơn' })).body.code, 'TECHNICIAN_NOT_ELIGIBLE');
    // (Repo giả không rollback: mở lại phân công vừa bị hủy trong lượt thất bại.)
    const active = repo.state.assignments.find((a) => a.visit_id === v2.visit_id && a.technician_id === 40);
    active.assignment_status = 'ACTIVE';
    const swapped = await call('MANAGER', 'PATCH', '/11/follow-up-visit', { technician_id: 44, reason: 'Đổi thợ gần hơn' });
    assert.equal(swapped.status, 200);
    assert.deepEqual([swapped.body.data.time_changed, swapped.body.data.technician_changed, swapped.body.data.technician_id], [false, true, 44]);
    assert.equal(active.assignment_status, 'CANCELLED');
    assert.equal(repo.state.changes.length, 2, 'chỉ đổi thợ thì không ghi lịch sử đổi giờ');

    // Thợ đã xuất phát: không đổi nữa.
    repo.state.assignments.find((a) => a.technician_id === '44').travel_started_at = NOW;
    assert.equal((await call('MANAGER', 'PATCH', '/11/follow-up-visit', { scheduled_start: iso(60), scheduled_end: iso(62), reason: 'Khách bận' })).body.code, 'CANNOT_RESCHEDULE');
  } finally { server.close(); }
});

test('Đổi giờ tái khám, giữ thợ: thợ không có ca chứa giờ bắt đầu mới -> 409 NO_SHIFT (tắt nhận việc vẫn bỏ qua)', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo, { 40: ['NOT_ACCEPTING_JOBS', 'NO_SHIFT'] });
  try {
    assert.equal((await call('MANAGER', 'POST', '/11/follow-up-visit', { scheduled_start: iso(24), scheduled_end: iso(26), technician_id: 42 })).status, 201);
    repo.state.assignments.find((a) => a.technician_id === '42').technician_id = 40;
    const moved = await call('MANAGER', 'PATCH', '/11/follow-up-visit', { scheduled_start: iso(48), scheduled_end: iso(50), reason: 'Khách đi công tác' });
    assert.deepEqual([moved.status, moved.body.code, moved.body.errors.map((e) => e.message)], [409, 'TECHNICIAN_NOT_ELIGIBLE', ['NO_SHIFT']]);
  } finally { server.close(); }
});
