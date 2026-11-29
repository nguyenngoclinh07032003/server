import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkingDays, createHolidaysService } from '../src/modules/holidays/holidays.service.js';
import { buildOfficeSchedule, isPaidLeave, monthOf } from '../src/modules/attendance/attendance.policy.js';
import { createLeavesService } from '../src/modules/attendance/leaves.service.js';
import { createBookingOps } from '../src/modules/customer-requests/customer-requests.service.js';
import { createAccountScope } from '../src/modules/roles/account-scope.js';
import { defaultPermissionsForRole } from '../src/shared/constants/permissions.js';
import { recordingNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { vnYmd, addDaysYmd } from '../src/shared/utils/vn-date.js';
import { bookingWindowViolation } from '../src/modules/holidays/booking-window.policy.js';

/*
 * Nhóm chốt 23/11/2026:
 *  - NVVP (OFFICE_STAFF, MANAGER): 2 ca S / C, Thứ 2 – Thứ 7; Chủ nhật + ngày lễ nghỉ. Thợ giữ ca thợ.
 *  - Không có đơn xin nghỉ: nhân viên báo ngoài hệ thống, quản lý ghi / hủy nghỉ theo ca kèm lý do.
 *  - 3 ca nghỉ có lương / tháng dương lịch; quá thì vẫn ghi, đánh dấu không lương.
 *  - Khách không đặt lịch Chủ nhật / ngày lễ; văn phòng được vượt bằng allow_non_working_day.
 */
const rejectsWith = (promise, code) => assert.rejects(promise, (e) => { assert.equal(e.code, code); return true; });
const HOLIDAYS = { '2026-12-01': 'Ngày lễ thử' };
const holidayRepo = () => ({
  async find(day) { return HOLIDAYS[day] ? { holiday_date: day, holiday_name: HOLIDAYS[day] } : null; },
  async list({ from, to }) {
    return Object.entries(HOLIDAYS).filter(([d]) => d >= from && d <= to).map(([d, n]) => ({ holiday_date: d, holiday_name: n }));
  },
});
const vn = (s) => new Date(`${s}+07:00`);
// Chủ nhật sắp tới (cách hôm nay ít nhất 2 ngày, giờ VN) có thứ Hai liền sau không phải ngày lễ thử: luồng đặt đơn
// chặn giờ hẹn đã qua (VALIDATION_ERROR) trước khi xét ngày nghỉ, nên không viết cứng ngày.
function upcomingSundayAndMonday() {
  for (let d = 2; ; d += 1) {
    const sunday = vnYmd(new Date(Date.now() + d * 86400000));
    const monday = addDaysYmd(sunday, 1);
    if (new Date(`${sunday}T12:00:00+07:00`).getUTCDay() === 0 && !HOLIDAYS[sunday] && !HOLIDAYS[monday]) return { sunday, monday };
  }
}

test('Ngày làm việc: chặn Chủ nhật / ngày lễ theo giờ VN; văn phòng được vượt', async () => {
  const days = createWorkingDays(holidayRepo)();
  await rejectsWith(days.assertBookable(vn('2026-11-29T09:00:00')), 'NON_WORKING_DAY'); // Chủ nhật
  await assert.rejects(days.assertBookable(vn('2026-12-01T09:00:00')), (e) => e.details[0].message === 'HOLIDAY:Ngày lễ thử');
  // 23:30 thứ 7 giờ VN là 16:30 UTC thứ 7 -> vẫn là thứ 7; 00:30 Chủ nhật VN (17:30 UTC thứ 7) -> Chủ nhật.
  await days.assertBookable(vn('2026-11-28T23:30:00'));
  await rejectsWith(days.assertBookable(vn('2026-11-29T00:30:00')), 'NON_WORKING_DAY');
  await days.assertBookable(vn('2026-11-29T09:00:00'), { allowOverride: true });
  await days.assertBookable(null); // đơn chưa có giờ hẹn: không chặn
  assert.equal(await days.nonWorking('2026-11-30'), null);
});

test('API ngày lễ: khoảng ngày hợp lệ, thêm trùng -> 409, xóa không có -> 404', async () => {
  const store = new Map();
  const repo = () => ({
    async list() { return [...store].map(([d, n]) => ({ holiday_date: d, holiday_name: n })); },
    async insert({ day, name }) { if (store.has(day)) return false; store.set(day, name); return true; },
    async remove(day) { return store.delete(day) ? 1 : 0; },
  });
  const service = createHolidaysService({ transaction: (w) => w({}), repository: repo });
  await service.create('1', { date: '2027-02-06', name: 'Tết Nguyên đán' });
  await rejectsWith(service.create('1', { date: '2027-02-06', name: 'Trùng' }), 'HOLIDAY_EXISTS');
  assert.deepEqual((await service.list({ from: '2027-01-01', to: '2027-12-31' })).holidays, [{ date: '2027-02-06', name: 'Tết Nguyên đán' }]);
  await rejectsWith(service.list({ from: '2027-01-01', to: '2028-12-31' }), 'VALIDATION_ERROR');
  await service.remove('2027-02-06');
  await rejectsWith(service.remove('2027-02-06'), 'HOLIDAY_NOT_FOUND');
});

test('Lịch ca theo luật: Thứ 2 – Thứ 7 có ca S / C, Chủ nhật + ngày lễ không ca, ca nghỉ có / không lương', () => {
  const shifts = [{ shift_id: '1', shift_code: 'S', shift_name: 'Ca sáng' }, { shift_id: '2', shift_code: 'C', shift_name: 'Ca chiều' }];
  const days = buildOfficeSchedule({
    from: '2026-11-28', to: '2026-12-01', shifts, holidays: new Map(Object.entries(HOLIDAYS)),
    leaves: [{ leave_id: '9', leave_date: '2026-11-30', shift_id: '2', is_paid: false }],
  });
  assert.deepEqual(days.map((d) => [d.date, d.dayType, d.shifts.map((s) => s.status).join('/')]), [
    ['2026-11-28', 'WORKDAY', 'WORK/WORK'],
    ['2026-11-29', 'SUNDAY', ''],
    ['2026-11-30', 'WORKDAY', 'WORK/LEAVE_UNPAID'],
    ['2026-12-01', 'HOLIDAY', ''],
  ]);
  assert.deepEqual(monthOf('2026-02-14'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual([0, 2, 3].map((n) => isPaidLeave(n)), [true, true, false]);
});

// Repository chấm công giả cho phần nghỉ: nhân viên 10 (OFFICE_STAFF), quản lý 11 / 12 (MANAGER), thợ 20.
function leaveFixture() {
  const users = {
    1: { user_id: '1', role_code: 'ADMIN' }, 10: { user_id: '10', role_code: 'OFFICE_STAFF' },
    11: { user_id: '11', role_code: 'MANAGER' }, 12: { user_id: '12', role_code: 'MANAGER' }, 20: { user_id: '20', role_code: 'TECHNICIAN' },
  };
  const shifts = [
    { shift_id: '1', shift_code: 'S', shift_name: 'Ca sáng', start_hhmm: '08:00', end_hhmm: '12:00' },
    { shift_id: '2', shift_code: 'C', shift_name: 'Ca chiều', start_hhmm: '13:30', end_hhmm: '17:30' },
  ];
  const leaves = [];
  const recorded = [];
  const repo = {
    lockUser: async (id) => users[id] ?? null,
    findStaff: async (id) => users[id] ?? null,
    officeScheduleShifts: async () => shifts,
    recordedOn: async (userId, day) => recorded.filter((r) => r.user_id === String(userId) && r.day === day),
    activeLeaves: async (userId, from, to) => leaves.filter((l) => l.user_id === String(userId) && l.status === 'ACTIVE'
      && l.leave_date >= from && l.leave_date <= to),
    countPaidLeaves: async (userId, from, to) => leaves.filter((l) => l.user_id === String(userId) && l.status === 'ACTIVE'
      && l.is_paid && l.leave_date >= from && l.leave_date <= to).length,
    insertLeave: async (f) => { const l = { ...f, leave_id: String(leaves.length + 1), user_id: String(f.user_id), shift_id: String(f.shift_id) }; leaves.push(l); return l.leave_id; },
    updateLeave: async (id, f) => Object.assign(leaves.find((l) => l.leave_id === String(id)), f),
    findLeave: async (id) => {
      const l = leaves.find((x) => x.leave_id === String(id));
      return l && { ...l, role_code: users[l.user_id].role_code, shift_name: shifts.find((s) => s.shift_id === l.shift_id).shift_name };
    },
  };
  const notifier = recordingNotifier();
  const service = createLeavesService({
    transaction: (w) => w({}), repository: () => repo, holidays: holidayRepo, notifier,
    accountScope: createAccountScope({ permissionsForRole: async (code) => defaultPermissionsForRole(code) }),
  });
  const actor = (id) => ({ userId: String(id), roleCode: users[id].role_code, permissions: new Set(defaultPermissionsForRole(users[id].role_code)) });
  return { service, leaves, recorded, actor, sent: notifier.sent };
}

test('Quản lý ghi nghỉ theo ca kèm lý do: có hiệu lực ngay, 3 ca có lương / tháng, ca thứ 4 không lương, báo nhân viên', async () => {
  const f = leaveFixture();
  const reason = 'Nhân viên báo ốm qua Zalo';
  const day1 = await f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-11-24', reason }); // cả ngày = S + C
  assert.deepEqual(day1.items.map((i) => [i.shiftCode, i.isPaid]), [['S', true], ['C', true]]);
  const day2 = await f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-11-25', shiftCodes: ['S', 'C'], reason });
  assert.deepEqual(day2.items.map((i) => i.isPaid), [true, false], 'ca thứ 4 trong tháng không lương');
  // Tháng sau đếm lại từ đầu.
  assert.equal((await f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-12-02', shiftCodes: ['S'], reason })).items[0].isPaid, true);
  assert.equal(f.sent.filter((n) => n.type === 'LEAVE_RECORDED').length, 5);
  assert.ok(f.sent[0].body.includes(reason));

  await rejectsWith(f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-11-24', shiftCodes: ['S'], reason }), 'LEAVE_DUPLICATE');
  await rejectsWith(f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-11-29', reason }), 'NOT_A_WORKING_DAY');
  await rejectsWith(f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-12-01', reason }), 'NOT_A_WORKING_DAY');
  await rejectsWith(f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-11-26' }), 'VALIDATION_ERROR'); // thiếu lý do
  f.recorded.push({ user_id: '10', day: '2026-11-27', shift_id: '1' });
  await rejectsWith(f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-11-27', shiftCodes: ['S'], reason }), 'SHIFT_ALREADY_RECORDED');
});

test('Phạm vi ghi nghỉ: không tự sửa lịch mình, MANAGER không sửa MANAGER khác, thợ không có lịch ca văn phòng', async () => {
  const f = leaveFixture();
  const body = (userId) => ({ userId, leaveDate: '2026-11-24', reason: 'Báo nghỉ việc riêng' });
  await rejectsWith(f.service.create(f.actor(11), body(11)), 'CANNOT_EDIT_OWN_SCHEDULE');
  await rejectsWith(f.service.create(f.actor(11), body(12)), 'FORBIDDEN');
  await rejectsWith(f.service.create(f.actor(11), body(20)), 'SCHEDULE_NOT_APPLICABLE');
  await f.service.create(f.actor(1), body(12)); // ADMIN ghi nghỉ cho MANAGER
  assert.equal(f.leaves.length, 2);
});

test('Hủy nghỉ (đi làm lại) bắt buộc lý do, trả lại suất phép; lịch tháng hiện đúng trạng thái', async () => {
  const f = leaveFixture();
  const reason = 'Báo nghỉ việc riêng';
  await f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-11-24', reason });
  await f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-11-25', shiftCodes: ['S'], reason });
  await rejectsWith(f.service.cancel(f.actor(11), '1', {}), 'VALIDATION_ERROR');
  await f.service.cancel(f.actor(11), '1', { reason: 'Nhân viên vẫn đi làm buổi sáng' });
  await rejectsWith(f.service.cancel(f.actor(11), '1', { reason: 'Hủy lần nữa' }), 'LEAVE_NOT_ACTIVE');
  assert.equal(f.sent.at(-1).type, 'LEAVE_CANCELLED');
  // Ghi thêm 1 ca: suất đã trả lại nên vẫn có lương (đang dùng 2/3).
  assert.equal((await f.service.create(f.actor(11), { userId: 10, leaveDate: '2026-11-26', shiftCodes: ['C'], reason })).items[0].isPaid, true);

  const schedule = await f.service.mySchedule(f.actor(10), { month: '11', year: '2026' });
  assert.deepEqual([schedule.paidLeaveLimit, schedule.paidLeaveUsed], [3, 3]);
  const byDate = Object.fromEntries(schedule.days.map((d) => [d.date, d]));
  assert.deepEqual(byDate['2026-11-24'].shifts.map((s) => s.status), ['WORK', 'LEAVE_PAID']);
  assert.equal(byDate['2026-11-29'].dayType, 'SUNDAY');
  await rejectsWith(f.service.mySchedule(f.actor(20), { month: '11', year: '2026' }), 'SCHEDULE_NOT_APPLICABLE');
});

test('Đặt đơn: khách không đặt Chủ nhật / ngày lễ; văn phòng (HOTLINE) vượt được bằng allow_non_working_day', async () => {
  const reached = [];
  const repository = () => ({ async lockCustomer() { reached.push('next-step'); throw Object.assign(new Error('stop'), { code: 'STOP' }); } });
  // Test này chỉ xét luật Chủ nhật / ngày lễ; khung nhận lịch (45 phút, 08–20h, 7 ngày) có test riêng bên dưới.
  const real = createWorkingDays(holidayRepo);
  const workingDays = (client) => ({ ...real(client), async assertBookingWindow() {} });
  const { book } = createBookingOps({ repository, workingDays, dispatch: () => ({}) });
  const customer = { customer_id: '5' };
  const days = upcomingSundayAndMonday();
  const sunday = `${days.sunday}T09:00:00+07:00`;
  await rejectsWith(book({}, { customer, actorId: '9', data: { preferred_time: sunday } }), 'NON_WORKING_DAY');
  // Khách gửi cờ vượt cũng không có tác dụng (chỉ văn phòng).
  await rejectsWith(book({}, { customer, actorId: '9', data: { preferred_time: sunday, allow_non_working_day: true } }), 'NON_WORKING_DAY');
  await rejectsWith(book({}, { customer, actorId: '9', source: 'HOTLINE', data: { preferred_time: sunday } }), 'NON_WORKING_DAY');
  await rejectsWith(book({}, { customer, actorId: '9', source: 'HOTLINE', data: { preferred_time: sunday, allow_non_working_day: true } }), 'STOP');
  await rejectsWith(book({}, { customer, actorId: '9', data: { preferred_time: `${days.monday}T09:00:00+07:00` } }), 'STOP');
  assert.equal(reached.length, 2);
});

test('Khung nhận lịch: đặt trước ≥ 45 phút, 08:00–20:00 giờ VN, trong 7 ngày (tính cả hôm nay)', () => {
  const now = vn('2026-12-02T10:00:00'); // thứ 4, 10:00 VN
  const reason = (s) => bookingWindowViolation(vn(s), now);
  assert.equal(bookingWindowViolation(new Date(now.getTime() + 44 * 60_000), now), 'TOO_SOON');
  assert.equal(bookingWindowViolation(new Date(now.getTime() + 45 * 60_000), now), null);
  assert.equal(reason('2026-12-03T07:59:00'), 'OUTSIDE_HOURS');
  assert.equal(reason('2026-12-03T08:00:00'), null);
  assert.equal(reason('2026-12-03T20:00:00'), null); // app cho chọn tới 20:00
  assert.equal(reason('2026-12-03T20:01:00'), 'OUTSIDE_HOURS');
  assert.equal(reason('2026-12-08T09:00:00'), null); // hôm nay + 6 = ngày thứ 7
  assert.equal(reason('2026-12-09T09:00:00'), 'TOO_FAR');
  // Ngày tính theo giờ VN: 23:30 VN ngày 02/12 vẫn là "hôm nay" 02/12 -> 08/12 còn trong hạn, 09/12 thì không.
  const lateNight = vn('2026-12-02T23:30:00');
  assert.equal(bookingWindowViolation(vn('2026-12-08T19:00:00'), lateNight), null);
  assert.equal(bookingWindowViolation(vn('2026-12-09T08:00:00'), lateNight), 'TOO_FAR');
});

test('Khung nhận lịch khi đặt đơn: khách luôn bị chặn; văn phòng (HOTLINE) vượt được bằng allow_outside_booking_window', async () => {
  const reached = [];
  const repository = () => ({ async lockCustomer() { reached.push('next-step'); throw Object.assign(new Error('stop'), { code: 'STOP' }); } });
  // Bỏ luật Chủ nhật / ngày lễ (test riêng ở trên) để ngày tương đối không rơi vào Chủ nhật làm lệch kết quả.
  const real = createWorkingDays(holidayRepo);
  const workingDays = (client) => ({ ...real(client), async assertBookable() {} });
  const { book } = createBookingOps({ repository, workingDays, dispatch: () => ({}) });
  const customer = { customer_id: '5' };
  const vnDayAt = (offset, hhmm) => `${vnYmd(new Date(Date.now() + offset * 86400000))}T${hhmm}:00+07:00`;
  const soon = new Date(Date.now() + 10 * 60_000).toISOString();
  const blocked = (data, source) => assert.rejects(book({}, { customer, actorId: '9', source, data }), (e) => {
    assert.equal(e.code, 'OUTSIDE_BOOKING_WINDOW');
    return true;
  });

  await blocked({ preferred_time: soon });
  await blocked({ preferred_time: vnDayAt(1, '21:00') });
  await blocked({ preferred_time: vnDayAt(10, '10:00') });
  // Khách gửi cờ vượt cũng không có tác dụng.
  await blocked({ preferred_time: vnDayAt(10, '10:00'), allow_outside_booking_window: true });
  await blocked({ preferred_time: vnDayAt(10, '10:00') }, 'HOTLINE');
  await rejectsWith(book({}, { customer, actorId: '9', data: { preferred_time: vnDayAt(1, '10:00') } }), 'STOP');
  await rejectsWith(book({}, { customer, actorId: '9', source: 'HOTLINE', data: { preferred_time: soon, allow_outside_booking_window: true } }), 'STOP');
  await rejectsWith(book({}, { customer, actorId: '9', source: 'HOTLINE', data: { preferred_time: vnDayAt(10, '10:00'), allow_outside_booking_window: true } }), 'STOP');
  assert.equal(reached.length, 3);
});
