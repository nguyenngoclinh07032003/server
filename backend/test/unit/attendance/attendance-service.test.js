import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttendanceService } from '../../../src/modules/attendance/attendance.service.js';
import { createAccountScope } from '../../../src/modules/roles/account-scope.js';
import { defaultPermissionsForRole } from '../../../src/shared/constants/permissions.js';
import { recordingNotifier } from '../../../src/modules/notifications/notifications.notifier.js';

/*
 * Đặc tả nhóm chốt 19-20/11/2026 (docs/PROMPT_FE_CHAM_CONG_LUONG_V2.md):
 *  - Mô hình VietHaShop: chọn ca -> Vào ca -> chờ duyệt từng ca; quản lý ghi nhận hộ; không có "ra ca".
 *  - Văn phòng chọn ca trong DANH MỤC; thợ chọn ca ĐIỀU PHỐI xếp trong ngày.
 *  - Vào ca bắt buộc GPS. Văn phòng ngoài bán kính: bắt buộc ghi chú, gắn cờ ngoài văn phòng. Thợ chỉ lưu toạ độ.
 *  - ADMIN không chấm công. Không tự duyệt ca của mình. MANAGER không thao tác trên MANAGER khác.
 */
const vn = (s) => new Date(`${s}+07:00`);
const HQ = { latitude: 21.0285, longitude: 105.8542, radiusM: 150 };
const AT_HQ = { latitude: 21.0285, longitude: 105.8542, accuracyM: 10 };
const FAR = { latitude: 21.04, longitude: 105.8542, accuracyM: 10 }; // ~1.3 km

function setup({ office = HQ, holidays = {}, uniqueOnInsert = false } = {}) {
  const clock = { now: vn('2026-11-16T08:05:00') }; // Thứ 2
  const users = {
    1: { user_id: '1', role_code: 'ADMIN', account_status: 'ACTIVE', full_name: 'Admin' },
    10: { user_id: '10', role_code: 'OFFICE_STAFF', account_status: 'ACTIVE', full_name: 'Văn phòng' },
    11: { user_id: '11', role_code: 'MANAGER', account_status: 'ACTIVE', full_name: 'Quản lý' },
    12: { user_id: '12', role_code: 'MANAGER', account_status: 'ACTIVE', full_name: 'Quản lý 2' },
    20: { user_id: '20', role_code: 'TECHNICIAN', account_status: 'ACTIVE', full_name: 'Thợ' },
    21: { user_id: '21', role_code: 'TECHNICIAN', account_status: 'ACTIVE', full_name: 'Thợ 2' },
  };
  const shifts = [
    { shift_id: '1', shift_code: 'S', shift_name: 'Ca sáng', start_hhmm: '08:00', end_hhmm: '12:00', is_active: true, sort_order: 10 },
    { shift_id: '2', shift_code: 'C', shift_name: 'Ca chiều', start_hhmm: '13:30', end_hhmm: '17:30', is_active: true, sort_order: 20 },
    { shift_id: '3', shift_code: 'OLD', shift_name: 'Ca cũ', start_hhmm: '06:00', end_hhmm: '07:00', is_active: false, sort_order: 30 },
  ];
  const techShifts = [
    { shift_id: '70', technician_id: '20', starts_at: vn('2026-11-16T08:00:00'), ends_at: vn('2026-11-16T17:00:00'), shift_status: 'AVAILABLE' },
    { shift_id: '71', technician_id: '21', starts_at: vn('2026-11-16T08:00:00'), ends_at: vn('2026-11-16T17:00:00'), shift_status: 'AVAILABLE' },
    { shift_id: '72', technician_id: '20', starts_at: vn('2026-11-17T08:00:00'), ends_at: vn('2026-11-17T17:00:00'), shift_status: 'AVAILABLE' },
    { shift_id: '73', technician_id: '20', starts_at: vn('2026-11-16T18:00:00'), ends_at: vn('2026-11-16T20:00:00'), shift_status: 'CANCELLED' },
  ];
  const days = [];
  const entries = [];
  const leaves = [];
  let nextId = 100;
  const vnDay = (d) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);
  const dayOf = (id) => days.find((d) => d.attendance_id === String(id));

  const repo = {
    lockUser: async (id) => users[id] ?? null,
    findStaff: async (id) => users[id] ?? null,
    listShifts: async () => shifts,
    findShift: async (id) => shifts.find((s) => s.shift_id === String(id)) ?? null,
    technicianShiftsOn: async (userId, day) => techShifts.filter((t) => t.technician_id === String(userId)
      && t.shift_status === 'AVAILABLE' && vnDay(t.starts_at) === day),
    findTechnicianShift: async (id) => {
      const t = techShifts.find((x) => x.shift_id === String(id));
      return t && { ...t, start_day: vnDay(t.starts_at) };
    },
    ensureDay: async (userId, day) => {
      let d = days.find((x) => x.user_id === String(userId) && x.work_date === day);
      if (!d) { d = { attendance_id: String(nextId++), user_id: String(userId), work_date: day, is_day_off: false, is_locked: false, note: null }; days.push(d); }
      return d;
    },
    findDay: async (id) => { const d = dayOf(id); return d && { ...d, role_code: users[d.user_id].role_code }; },
    updateDay: async (id, f) => { const d = dayOf(id); for (const [k, v] of Object.entries(f)) if (v !== undefined) d[k] = v; },
    deleteDay: async (id) => days.splice(days.indexOf(dayOf(id)), 1),
    countEntries: async (id, { excludeRejected = false } = {}) =>
      entries.filter((e) => e.attendance_id === String(id) && (!excludeRejected || e.status !== 'rejected')).length,
    recordedOn: async (userId, day) => entries.filter((e) => { const d = dayOf(e.attendance_id); return d.user_id === String(userId) && d.work_date === day; }),
    technicianShiftRecorded: async (id) => entries.some((e) => e.technician_shift_id === String(id)),
    insertEntry: async (f) => {
      // Giả lập 2 lần chấm cùng ca ghi song song: ràng buộc UNIQUE của DB chặn lần sau (23505).
      if (uniqueOnInsert) throw Object.assign(new Error('duplicate key'), { parent: { code: '23505' } });
      const e = { ...f, entry_id: String(nextId++), attendance_id: String(f.attendance_id),
      shift_id: f.shift_id == null ? null : String(f.shift_id), technician_shift_id: f.technician_shift_id == null ? null : String(f.technician_shift_id) };
    entries.push(e); return e.entry_id; },
    updateEntry: async (id, f) => Object.assign(entries.find((e) => e.entry_id === String(id)), f),
    deleteEntry: async (id) => entries.splice(entries.findIndex((e) => e.entry_id === String(id)), 1),
    findEntry: async (dayId, id) => entries.find((e) => e.entry_id === String(id) && e.attendance_id === String(dayId)) ?? null,
    activeLeaves: async (userId, from, to) => leaves.filter((l) => l.user_id === String(userId) && l.status === 'ACTIVE'
      && l.leave_date >= from && l.leave_date <= to),
  };
  const notifier = recordingNotifier();
  const service = createAttendanceService({
    notifier,
    transaction: (work) => work({}),
    repository: () => repo,
    accountScope: createAccountScope({ permissionsForRole: async (code) => defaultPermissionsForRole(code) }),
    office,
    now: () => clock.now,
    // Ngày lễ giả: { 'YYYY-MM-DD': 'Tên' }.
    holidays: () => ({ async find(day) { return holidays[day] ? { holiday_date: day, holiday_name: holidays[day] } : null; } }),
  });
  const actor = (id) => ({ userId: String(id), roleCode: users[id].role_code, permissions: new Set(defaultPermissionsForRole(users[id].role_code)) });
  return { service, clock, days, entries, shifts, leaves, actor, notifications: notifier.sent };
}

const rejectsWith = (promise, code) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code);
  return true;
});

test('văn phòng vào ca trong vùng: ca danh mục, chờ duyệt, lưu toạ độ + khoảng cách, chụp mã / tên / giờ ca', async () => {
  const f = setup();
  const res = await f.service.checkIn(f.actor(10), { shiftId: 1, ...AT_HQ });
  assert.deepEqual([res.date, res.outsideOfficeArea, res.distanceM], ['2026-11-16', false, 0]);
  const e = f.entries[0];
  assert.deepEqual([e.entry_type, e.source, e.status, e.shift_code, e.shift_name, e.start_time, e.end_time],
    ['CATALOG', 'self', 'pending', 'S', 'Ca sáng', '08:00', '12:00']);
  assert.equal(e.check_in_latitude, 21.0285);
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 1, ...AT_HQ }), 'ATTENDANCE_SHIFT_DUPLICATE');
  await f.service.checkIn(f.actor(10), { shiftId: 2, ...AT_HQ }); // ca khác cùng ngày: được
  assert.equal(f.entries.length, 2);
});

test('văn phòng ngoài vùng: không ghi chú -> 409 và không ghi gì; có ghi chú -> gắn cờ ngoài văn phòng', async () => {
  const f = setup();
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 1, ...FAR }), 'OUTSIDE_OFFICE_AREA');
  assert.equal(f.entries.length, 0);
  const res = await f.service.checkIn(f.actor(10), { shiftId: 1, ...FAR, note: 'Đi gặp khách hàng' });
  assert.equal(res.outsideOfficeArea, true);
  assert.ok(res.distanceM > 1000);
  assert.equal(f.entries[0].employee_note, 'Đi gặp khách hàng');
});

test('chưa cấu hình toạ độ văn phòng -> không xét vùng', async () => {
  const f = setup({ office: null });
  const res = await f.service.checkIn(f.actor(10), { shiftId: 1, ...FAR });
  assert.deepEqual([res.outsideOfficeArea, res.distanceM], [false, null]);
});

test('văn phòng phải chọn ca danh mục đang bật; không dùng ca thợ', async () => {
  const f = setup();
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 3, ...AT_HQ }), 'SHIFT_NOT_USABLE');
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 999, ...AT_HQ }), 'SHIFT_NOT_USABLE');
  await rejectsWith(f.service.checkIn(f.actor(10), { technicianShiftId: 70, ...AT_HQ }), 'SHIFT_NOT_USABLE');
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 1, technicianShiftId: 70, ...AT_HQ }), 'VALIDATION_ERROR');
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 1 }), 'VALIDATION_ERROR'); // thiếu toạ độ
});

test('thợ vào ca theo lịch điều phối hôm nay của chính mình; không giới hạn vùng; chụp ca CT', async () => {
  const f = setup();
  const res = await f.service.checkIn(f.actor(20), { technicianShiftId: 70, ...FAR });
  assert.deepEqual([res.outsideOfficeArea, res.distanceM], [false, null]);
  const e = f.entries[0];
  assert.deepEqual([e.entry_type, e.technician_shift_id, e.shift_code, e.shift_name], ['TECHNICIAN_SHIFT', '70', 'CT', 'Ca thợ 08:00–17:00']);
  await rejectsWith(f.service.checkIn(f.actor(20), { technicianShiftId: 70, ...FAR }), 'ATTENDANCE_SHIFT_DUPLICATE');
  for (const id of [71, 72, 73]) { // ca của thợ khác / ngày mai / đã hủy
    await rejectsWith(f.service.checkIn(f.actor(20), { technicianShiftId: id, ...FAR }), 'TECHNICIAN_SHIFT_NOT_USABLE');
  }
  await rejectsWith(f.service.checkIn(f.actor(20), { shiftId: 1, ...FAR }), 'TECHNICIAN_SHIFT_NOT_USABLE');
});

test('ADMIN không chấm công; ngày nghỉ / ngày đã khóa / quá 6 ca bị chặn', async () => {
  const f = setup();
  await rejectsWith(f.service.checkIn(f.actor(1), { shiftId: 1, ...AT_HQ }), 'ATTENDANCE_NOT_APPLICABLE');
  await f.service.checkIn(f.actor(10), { shiftId: 1, ...AT_HQ });
  f.days[0].is_day_off = true;
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 2, ...AT_HQ }), 'ATTENDANCE_DAY_OFF');
  f.days[0].is_day_off = false;
  f.days[0].is_locked = true;
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 2, ...AT_HQ }), 'ATTENDANCE_LOCKED');
  f.days[0].is_locked = false;
  for (let i = 0; i < 5; i++) f.entries.push({ attendance_id: f.days[0].attendance_id, entry_id: `x${i}`, status: 'pending' });
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 2, ...AT_HQ }), 'ATTENDANCE_SHIFT_LIMIT');
});

test('danh sách ca được chấm: văn phòng = danh mục đang bật (+ đã chấm), thợ = ca điều phối hôm nay', async () => {
  const f = setup();
  await f.service.checkIn(f.actor(10), { shiftId: 1, ...AT_HQ });
  const office = await f.service.myShiftOptions(f.actor(10));
  assert.equal(office.kind, 'OFFICE');
  assert.deepEqual(office.items.map((i) => [i.code, i.alreadyRecorded]), [['S', true], ['C', false]]);
  assert.deepEqual([office.requiresOfficeArea, office.officeArea], [true, { latitude: 21.0285, longitude: 105.8542, radiusM: 150 }]);
  const tech = await f.service.myShiftOptions(f.actor(20));
  assert.deepEqual([tech.kind, tech.officeArea, tech.items.map((i) => i.technicianShiftId)], ['TECHNICIAN', null, [70]]);
  await rejectsWith(f.service.myShiftOptions(f.actor(1)), 'ATTENDANCE_NOT_APPLICABLE');
});

test('ghi nhận hộ: đúng loại ca theo role, không ngày tương lai, không ghi cho MANAGER khác; ca ghi hộ vẫn chờ duyệt', async () => {
  const f = setup();
  await rejectsWith(f.service.record(f.actor(11), { userId: 10, workDate: '2026-11-17', shiftIds: [1] }), 'ATTENDANCE_FUTURE_DATE');
  await rejectsWith(f.service.record(f.actor(11), { userId: 12, workDate: '2026-11-16', shiftIds: [1] }), 'FORBIDDEN');
  await rejectsWith(f.service.record(f.actor(11), { userId: 20, workDate: '2026-11-16', shiftIds: [1] }), 'SHIFT_NOT_USABLE');
  await rejectsWith(f.service.record(f.actor(11), { userId: 10, workDate: '2026-11-16' }), 'VALIDATION_ERROR');
  const res = await f.service.record(f.actor(11), { userId: 10, workDate: '2026-11-16', shiftIds: [1, 2], note: 'Quên chấm' });
  assert.ok(res.attendanceId);
  assert.deepEqual(f.entries.map((e) => [e.source, e.status, e.recorded_by, e.checked_in_at ?? null]),
    [['manager', 'pending', '11', null], ['manager', 'pending', '11', null]]);
  assert.equal(f.days[0].note, 'Quên chấm');
  await f.service.record(f.actor(11), { userId: 20, workDate: '2026-11-16', technicianShiftIds: [70] });
  await rejectsWith(f.service.record(f.actor(11), { userId: 10, workDate: '2026-11-16', shiftIds: [1] }), 'ATTENDANCE_SHIFT_DUPLICATE');
});

test('duyệt: không tự duyệt ca của mình; từ chối bắt buộc lý do; MANAGER không duyệt MANAGER khác (ADMIN duyệt)', async () => {
  const f = setup();
  await f.service.checkIn(f.actor(10), { shiftId: 1, ...AT_HQ });
  const day = f.days[0].attendance_id;
  const entry = f.entries[0].entry_id;
  await rejectsWith(f.service.review(f.actor(10), day, entry, 'approved'), 'CANNOT_REVIEW_OWN');
  await rejectsWith(f.service.review(f.actor(11), day, entry, 'rejected', {}), 'VALIDATION_ERROR');
  await f.service.review(f.actor(11), day, entry, 'approved');
  assert.deepEqual([f.entries[0].status, f.entries[0].approved_by], ['approved', '11']);
  await f.service.review(f.actor(11), day, entry, 'rejected', { reason: 'Không có mặt' });
  assert.deepEqual([f.entries[0].status, f.entries[0].reject_reason], ['rejected', 'Không có mặt']);

  await f.service.checkIn(f.actor(12), { shiftId: 1, ...AT_HQ });
  const mgrDay = f.days[1].attendance_id;
  const mgrEntry = f.entries[1].entry_id;
  await rejectsWith(f.service.review(f.actor(11), mgrDay, mgrEntry, 'approved'), 'FORBIDDEN');
  await f.service.review(f.actor(1), mgrDay, mgrEntry, 'approved');
  assert.equal(f.entries[1].status, 'approved');
});

test('ngày nghỉ chỉ đặt được khi không còn ca chưa bị từ chối; xóa ca cuối thì xóa luôn dòng ngày', async () => {
  const f = setup();
  await f.service.checkIn(f.actor(10), { shiftId: 1, ...AT_HQ });
  const day = f.days[0].attendance_id;
  await rejectsWith(f.service.updateDay(f.actor(11), day, { isDayOff: true }), 'ATTENDANCE_DAY_HAS_SHIFTS');
  await f.service.deleteEntry(f.actor(11), day, f.entries[0].entry_id);
  assert.deepEqual([f.entries.length, f.days.length], [0, 0]);
});

test('thông báo chấm công: ca ngoài văn phòng báo người duyệt (trừ người chấm); duyệt / từ chối báo chủ ca kèm lý do', async () => {
  const f = setup();
  await f.service.checkIn(f.actor(10), { shiftId: 1, ...AT_HQ });
  assert.equal(f.notifications.length, 0, 'ca trong vùng không làm phiền người duyệt');
  const day = f.days[0].attendance_id;
  await f.service.review(f.actor(11), day, f.entries[0].entry_id, 'approved');
  await f.service.review(f.actor(11), day, f.entries[0].entry_id, 'rejected', { reason: 'Không có mặt' });
  assert.deepEqual(f.notifications.map((n) => [n.type, n.userIds]),
    [['ATTENDANCE_APPROVED', ['10']], ['ATTENDANCE_REJECTED', ['10']]]);
  assert.match(f.notifications[1].body, /Không có mặt/);

  const g = setup();
  await g.service.checkIn(g.actor(10), { shiftId: 1, ...FAR, note: 'Đi gặp khách hàng' });
  assert.deepEqual(g.notifications.map((n) => [n.type, n.to, n.permission, n.except]),
    [['ATTENDANCE_OUTSIDE_OFFICE', 'permission', 'attendance.review', '10']]);
});

// ---- Lịch ca NVVP (nhóm chốt 23/11): ca S / C, Thứ 2 – Thứ 7; Chủ nhật + ngày lễ nghỉ; quản lý ghi nghỉ theo ca.
test('NVVP không vào ca Chủ nhật / ngày lễ; danh sách ca trống kèm lý do', async () => {
  const sunday = setup();
  sunday.clock.now = vn('2026-11-22T08:05:00'); // Chủ nhật
  await rejectsWith(sunday.service.checkIn(sunday.actor(10), { shiftId: 1, ...AT_HQ }), 'NOT_A_WORKING_DAY');
  const options = await sunday.service.myShiftOptions(sunday.actor(10));
  assert.deepEqual([options.items.length, options.nonWorkingDay], [0, { reason: 'SUNDAY', holidayName: null }]);
  assert.equal(sunday.entries.length, 0);

  const holiday = setup({ holidays: { '2026-11-16': 'Ngày lễ thử' } });
  await rejectsWith(holiday.service.checkIn(holiday.actor(11), { shiftId: 2, ...AT_HQ }), 'NOT_A_WORKING_DAY');
  // Thợ vẫn vào ca thợ bình thường (lịch thợ giữ nguyên).
  await holiday.service.checkIn(holiday.actor(20), { technicianShiftId: 70, latitude: 21, longitude: 105 });
  assert.equal(holiday.entries.length, 1);
});

test('NVVP chỉ vào ca S / C; ca đã được ghi nghỉ thì 409 ON_LEAVE và danh sách ca đánh dấu onLeave', async () => {
  const f = setup();
  f.shifts.push({ shift_id: '4', shift_code: 'T', shift_name: 'Ca tối', start_hhmm: '18:00', end_hhmm: '21:00', is_active: true, sort_order: 40 });
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 4, ...AT_HQ }), 'SHIFT_NOT_USABLE');
  f.leaves.push({ leave_id: '1', user_id: '10', leave_date: '2026-11-16', shift_id: '1', status: 'ACTIVE', is_paid: true });
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 1, ...AT_HQ }), 'ON_LEAVE');
  const options = await f.service.myShiftOptions(f.actor(10));
  assert.deepEqual(options.items.map((i) => [i.code, i.onLeave]), [['S', true], ['C', false]]);
  await f.service.checkIn(f.actor(10), { shiftId: 2, ...AT_HQ });
  assert.equal(f.entries.length, 1);
});

test('chấm trùng ca do ghi song song (DB chặn UNIQUE 23505): vào ca và ghi hộ đều trả 409 ATTENDANCE_SHIFT_DUPLICATE', async () => {
  const f = setup({ uniqueOnInsert: true });
  await rejectsWith(f.service.checkIn(f.actor(10), { shiftId: 1, ...AT_HQ }), 'ATTENDANCE_SHIFT_DUPLICATE');
  await rejectsWith(f.service.record(f.actor(11), { userId: 10, workDate: '2026-11-16', shiftIds: [1] }), 'ATTENDANCE_SHIFT_DUPLICATE');
  assert.equal(f.entries.length, 0);
});
