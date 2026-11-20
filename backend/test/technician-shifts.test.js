// Ca làm việc của thợ + lịch theo ngày (SUC-038): văn phòng quản lý ca, thợ xem lịch của mình.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTechnicianShiftsService } from '../src/modules/technician-shifts/technician-shifts.service.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { recordingNotifier } from '../src/modules/notifications/notifications.notifier.js';

const ACCOUNTS = {
  MANAGER: { user_id: 2, username: 'manager01', role: { role_code: 'MANAGER' }, permissions: ['request.manage'] },
  STAFF: { user_id: 3, username: 'staff01', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.read.all'] },
  TECH: { user_id: 40, username: 'tech01', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned'] },
  CUST: { user_id: 7, username: 'customer01', role: { role_code: 'CUSTOMER' }, permissions: ['request.read.own'] },
};
const sessionService = {
  async authenticate(token) {
    if (!ACCOUNTS[token]) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    return ACCOUNTS[token];
  },
};

const at = (s) => new Date(`${s}+07:00`);
const TECHS = {
  40: { user_id: 40, username: 'tech01', employee_code: 'T01', account_status: 'ACTIVE', profile: { full_name: 'Thợ A' } },
  41: { user_id: 41, username: 'tech02', employee_code: 'T02', account_status: 'INACTIVE', profile: { full_name: 'Thợ B' } },
};

function fakeRepo() {
  const shifts = [];
  const jobs = [{
    assignment_id: 9, technician_id: 40, assignment_status: 'ACTIVE', technician: TECHS[40],
    visit: { visit_number: 1, visit_status: 'SCHEDULED', scheduled_start: at('2026-11-20T09:00:00'), scheduled_end: at('2026-11-20T11:00:00'),
      request: { request_id: 100, request_code: 'REQ-100', request_status: 'ASSIGNED' } },
  }];
  const overlap = (s, start, end) => s.starts_at < end && s.ends_at > start;
  const listCalls = [];
  return {
    shifts, listCalls,
    async lockTechnician(id) { const t = TECHS[id]; return t ? { user_id: t.user_id, account_status: t.account_status } : null; },
    async findShift(id) { return shifts.find((s) => String(s.shift_id) === String(id)) ?? null; },
    async findOverlap(techId, start, end, except) {
      return shifts.find((s) => String(s.technician_id) === String(techId) && s.shift_status !== 'CANCELLED'
        && String(s.shift_id) !== String(except) && overlap(s, start, end)) ?? null;
    },
    async insertShift(f) { const row = { shift_id: shifts.length + 1, ...f }; shifts.push(row); return row; },
    async updateShift(id, f) { Object.assign(shifts.find((s) => s.shift_id === id), f); },
    async getShift(id) { const s = shifts.find((x) => String(x.shift_id) === String(id)); return { ...s, technician: TECHS[s.technician_id] }; },
    async listShifts({ start, end, technicianIds, includeCancelled }) {
      listCalls.push({ start, end, technicianIds, includeCancelled });
      return shifts.filter((s) => overlap(s, start, end) && (!technicianIds || technicianIds.includes(String(s.technician_id)))
        && (includeCancelled || s.shift_status !== 'CANCELLED')).map((s) => ({ ...s, technician: TECHS[s.technician_id] }));
    },
    async listJobs({ start, end, technicianIds }) {
      return jobs.filter((j) => j.visit.scheduled_start >= start && j.visit.scheduled_start < end
        && (!technicianIds || technicianIds.includes(String(j.technician_id))));
    },
  };
}

async function start(repo) {
  const notifier = recordingNotifier();
  const technicianShiftsService = createTechnicianShiftsService({
    transaction: (w) => w({}), repository: () => repo, now: () => at('2026-11-20T08:00:00'), notifier,
  });
  const server = createApp({ sessionService, technicianShiftsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (token, method, path, body) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call, notifications: notifier.sent };
}

const shift = (startLocal, endLocal, extra = {}) => ({
  technician_id: 40, starts_at: `${startLocal}+07:00`, ends_at: `${endLocal}+07:00`, ...extra,
});

test('Ca làm việc: Manager tạo / sửa / hủy ca; chặn ca chồng nhau, sai giờ, thợ không hợp lệ; Staff chỉ xem', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    assert.equal((await call('STAFF', 'POST', '/office/shifts', shift('2026-11-20T08:00:00', '2026-11-20T17:00:00'))).status, 403, 'Staff không tạo ca');
    assert.equal((await call('TECH', 'GET', '/office/shifts?from=2026-11-20&to=2026-11-20')).status, 403);

    const created = await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-20T08:00:00', '2026-11-20T17:00:00'));
    assert.equal(created.status, 201);
    assert.equal(created.body.code, 'SHIFT_CREATED');
    assert.deepEqual(created.body.data.shift.technician, { technician_id: 40, full_name: 'Thợ A', employee_code: 'T01' });
    assert.equal(created.body.data.shift.shift_status, 'AVAILABLE');
    assert.equal(repo.shifts[0].created_by, 2);

    const clash = await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-20T16:00:00', '2026-11-20T20:00:00'));
    assert.equal(clash.status, 409);
    assert.equal(clash.body.code, 'SHIFT_OVERLAP');
    // Nối tiếp ngay sau ca cũ thì không tính chồng.
    assert.equal((await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-20T17:00:00', '2026-11-20T20:00:00'))).status, 201);

    assert.equal((await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-21T10:00:00', '2026-11-21T09:00:00'))).status, 400, 'kết thúc trước bắt đầu');
    assert.equal((await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-21T08:00:00', '2026-11-22T09:00:00'))).status, 400, 'quá 24 giờ');
    assert.equal((await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-21T08:00:00', '2026-11-21T12:00:00', { shift_status: 'UNAVAILABLE' }))).status, 400, 'UNAVAILABLE cần lý do');
    assert.equal((await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-21T08:00:00', '2026-11-21T12:00:00', { shift_status: 'CANCELLED', status_reason: 'abc' }))).status, 400, 'không tạo ca đã hủy');
    assert.equal((await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-21T08:00:00', '2026-11-21T12:00:00', { technician_id: 999 }))).body.code, 'TECHNICIAN_NOT_FOUND');
    assert.equal((await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-21T08:00:00', '2026-11-21T12:00:00', { technician_id: 41 }))).body.code, 'TECHNICIAN_INACTIVE');
    const off = await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-21T08:00:00', '2026-11-21T12:00:00', { shift_status: 'UNAVAILABLE', status_reason: 'Nghỉ phép' }));
    assert.equal(off.status, 201);
    assert.equal(off.body.data.shift.status_reason, 'Nghỉ phép');

    // Sửa giờ: chồng sang ca 17h-20h thì 409; trong phạm vi hợp lệ thì được.
    assert.equal((await call('MANAGER', 'PATCH', '/office/shifts/1', { ends_at: '2026-11-20T18:00:00+07:00' })).body.code, 'SHIFT_OVERLAP');
    const moved = await call('MANAGER', 'PATCH', '/office/shifts/1', { starts_at: '2026-11-20T07:00:00+07:00' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.data.shift.starts_at, at('2026-11-20T07:00:00').toISOString());
    assert.equal((await call('MANAGER', 'PATCH', '/office/shifts/1', {})).status, 400);
    assert.equal((await call('MANAGER', 'PATCH', '/office/shifts/999', { shift_status: 'AVAILABLE' })).status, 404);

    // Đổi UNAVAILABLE -> AVAILABLE bỏ lý do; hủy ca phải có lý do; ca đã hủy không sửa được nữa.
    const avail = await call('MANAGER', 'PATCH', '/office/shifts/3', { shift_status: 'AVAILABLE' });
    assert.equal(avail.body.data.shift.status_reason, null);
    assert.equal((await call('MANAGER', 'PATCH', '/office/shifts/2', { shift_status: 'CANCELLED' })).status, 400);
    const cancelled = await call('MANAGER', 'PATCH', '/office/shifts/2', { shift_status: 'CANCELLED', status_reason: 'Đổi lịch' });
    assert.equal(cancelled.body.data.shift.shift_status, 'CANCELLED');
    assert.equal((await call('MANAGER', 'PATCH', '/office/shifts/2', { shift_status: 'AVAILABLE' })).body.code, 'SHIFT_CANCELLED');
    // Ca đã hủy không còn chặn chồng giờ.
    assert.equal((await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-20T18:00:00', '2026-11-20T21:00:00'))).status, 201);

    // Danh sách: Staff xem được; mặc định ẩn ca đã hủy; giới hạn khoảng ngày.
    const list = await call('STAFF', 'GET', '/office/shifts?from=2026-11-20&to=2026-11-21');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.items.map((s) => s.shift_id).sort(), [1, 3, 4]);
    const withCancelled = await call('STAFF', 'GET', '/office/shifts?from=2026-11-20&to=2026-11-20&include_cancelled=true');
    assert.ok(withCancelled.body.data.items.some((s) => s.shift_status === 'CANCELLED'));
    assert.equal((await call('STAFF', 'GET', '/office/shifts?from=2026-11-21&to=2026-11-20')).status, 400);
    assert.equal((await call('STAFF', 'GET', '/office/shifts?from=2026-11-01&to=2026-12-15')).status, 400, 'quá 31 ngày');
    assert.equal((await call('STAFF', 'GET', '/office/shifts')).status, 400, 'from/to bắt buộc');
  } finally { server.close(); }
});

test('Lịch theo ngày (SUC-038): văn phòng xem ca + việc của đội; thợ chỉ xem lịch của mình; mặc định hôm nay giờ VN', async () => {
  const repo = fakeRepo();
  repo.shifts.push(
    { shift_id: 1, technician_id: 40, starts_at: at('2026-11-20T08:00:00'), ends_at: at('2026-11-20T17:00:00'), shift_status: 'AVAILABLE', status_reason: null },
    { shift_id: 2, technician_id: 41, starts_at: at('2026-11-20T13:00:00'), ends_at: at('2026-11-20T18:00:00'), shift_status: 'UNAVAILABLE', status_reason: 'Nghỉ ốm' },
  );
  const { server, call } = await start(repo);
  try {
    const sched = await call('STAFF', 'GET', '/office/shifts/schedule');
    assert.equal(sched.status, 200);
    assert.equal(sched.body.data.date, '2026-11-20');
    // Ngày VN 20/11 = [19/11 17:00Z, 20/11 17:00Z).
    assert.equal(repo.listCalls[0].start.toISOString(), '2026-11-19T17:00:00.000Z');
    assert.equal(repo.listCalls[0].end.toISOString(), '2026-11-20T17:00:00.000Z');
    const a = sched.body.data.technicians.find((t) => t.technician.technician_id === 40);
    assert.equal(a.shifts.length, 1);
    assert.deepEqual(a.jobs.map((j) => [j.assignment_id, j.request_code]), [[9, 'REQ-100']]);
    assert.equal(sched.body.data.technicians.find((t) => t.technician.technician_id === 41).jobs.length, 0);

    const one = await call('STAFF', 'GET', '/office/shifts/schedule?date=2026-11-20&technician_id=41');
    assert.deepEqual(one.body.data.technicians.map((t) => t.technician.technician_id), [41]);
    assert.equal((await call('STAFF', 'GET', '/office/shifts/schedule?date=20-11-2026')).status, 400);
    assert.equal((await call('CUST', 'GET', '/office/shifts/schedule')).status, 403);

    const mine = await call('TECH', 'GET', '/technician/schedule');
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.body.data.shifts.map((s) => s.shift_id), [1]);
    assert.equal(mine.body.data.jobs[0].scheduled_start, at('2026-11-20T09:00:00').toISOString());
    assert.equal((await call('TECH', 'GET', '/technician/schedule?date=2026-11-21')).body.data.jobs.length, 0);
    assert.equal((await call('TECH', 'GET', '/technician/schedule?technician_id=41')).status, 400, 'không xem lịch thợ khác');
    assert.equal((await call('CUST', 'GET', '/technician/schedule')).status, 403);
  } finally { server.close(); }
});

test('Ca làm việc: xếp / đổi / hủy ca thì báo đúng thợ, giờ theo giờ VN; thao tác bị chặn thì không báo', async () => {
  const repo = fakeRepo();
  const { server, call, notifications } = await start(repo);
  try {
    await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-20T16:00:00', '2026-11-20T08:00:00'));
    assert.equal(notifications.length, 0, 'tạo ca lỗi thì không báo');
    await call('MANAGER', 'POST', '/office/shifts', shift('2026-11-20T08:00:00', '2026-11-20T17:00:00'));
    await call('MANAGER', 'PATCH', '/office/shifts/1', { starts_at: '2026-11-20T07:00:00+07:00' });
    await call('MANAGER', 'PATCH', '/office/shifts/1', { shift_status: 'CANCELLED', status_reason: 'Thợ nghỉ ốm' });
    assert.deepEqual(notifications.map((n) => [n.type, n.userIds]),
      [['SHIFT_ASSIGNED', ['40']], ['SHIFT_UPDATED', ['40']], ['SHIFT_CANCELLED', ['40']]]);
    assert.match(notifications[0].body, /08:00 20\/11 – 17:00 20\/11/);
    assert.match(notifications[2].body, /Thợ nghỉ ốm/);
  } finally {
    server.close();
  }
});
