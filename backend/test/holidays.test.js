import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkingDays, createHolidaysService } from '../src/modules/holidays/holidays.service.js';
import { bookingWindowViolation } from '../src/modules/holidays/booking-window.policy.js';

const rejectsWith = (promise, code) => assert.rejects(promise, { code });
const HOLIDAYS = { '2026-12-01': 'Ngày lễ thử' };
const holidayRepo = () => ({
  async find(day) { return HOLIDAYS[day] ? { holiday_date: day, holiday_name: HOLIDAYS[day] } : null; },
  async list({ from, to }) {
    return Object.entries(HOLIDAYS).filter(([d]) => d >= from && d <= to).map(([d, n]) => ({ holiday_date: d, holiday_name: n }));
  },
});
const vn = (s) => new Date(`${s}+07:00`);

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

test('Service ngày lễ: khoảng ngày hợp lệ, thêm trùng -> 409, xóa không có -> 404', async () => {
  const store = new Map();
  const repo = () => ({
    async list() { return [...store].map(([d, n]) => ({ holiday_date: d, holiday_name: n })); },
    async insert({ day, name }) { if (store.has(day)) return false; store.set(day, name); return true; },
    async remove(day) { return store.delete(day) ? 1 : 0; },
  });
  const service = createHolidaysService({ transaction: (w) => w({}), repository: repo });
  await service.create('1', { date: '2027-02-06', name: 'Tết Nguyên đán' });
  await assert.rejects(service.create('1', { date: '2027-02-06', name: 'Trùng' }), {
    status: 409, code: 'HOLIDAY_EXISTS',
  });
  assert.deepEqual((await service.list({ from: '2027-01-01', to: '2027-12-31' })).holidays, [{ date: '2027-02-06', name: 'Tết Nguyên đán' }]);
  await rejectsWith(service.list({ from: '2027-01-01', to: '2028-12-31' }), 'VALIDATION_ERROR');
  await service.remove('2027-02-06');
  await assert.rejects(service.remove('2027-02-06'), {
    status: 404, code: 'HOLIDAY_NOT_FOUND', message: 'Public holiday not found.',
  });
});

test('closedDays gồm cả hai đầu mút và chỉ đếm một lần khi ngày lễ trùng Chủ nhật', async () => {
  const days = createWorkingDays(() => ({
    async list({ from, to }) {
      assert.deepEqual({ from, to }, { from: '2026-12-06', to: '2026-12-13' });
      return [
        { holiday_date: new Date('2026-12-06T00:00:00Z') },
        { holiday_date: '2026-12-09' },
      ];
    },
  }))();
  assert.deepEqual(await days.closedDays('2026-12-06', '2026-12-13'), new Set([
    '2026-12-06', '2026-12-09', '2026-12-13',
  ]));
});

test('assertSchedulable: bỏ chặn ngày nghỉ vẫn kiểm tra giờ hẹn và trả đúng trường lỗi', async () => {
  const days = createWorkingDays(holidayRepo)();
  await assert.rejects(days.assertSchedulable(vn('2026-12-06T07:59:00'), {
    now: vn('2026-12-05T12:00:00'),
    allowNonWorkingDay: true,
    field: 'scheduled_at',
  }), {
    status: 400,
    code: 'OUTSIDE_BOOKING_WINDOW',
    details: [{ field: 'scheduled_at', message: 'OUTSIDE_HOURS' }],
  });
});

test('assertSchedulable: bỏ chặn giờ hẹn vẫn từ chối ngày lễ', async () => {
  const days = createWorkingDays(holidayRepo)();
  await assert.rejects(days.assertSchedulable(vn('2026-12-01T09:00:00'), {
    now: vn('2026-12-01T08:30:00'),
    allowOutsideWindow: true,
    field: 'scheduled_at',
  }), {
    status: 400,
    code: 'NON_WORKING_DAY',
    details: [{ field: 'scheduled_at', message: 'HOLIDAY:Ngày lễ thử' }],
  });
});

test('Service ngày lễ: 400 ngày hợp lệ; 401 ngày hoặc khoảng đảo ngược bị từ chối', async () => {
  const calls = [];
  const service = createHolidaysService({
    repository: () => ({
      async list(range) { calls.push(range); return []; },
    }),
  });
  const range = { from: '2026-01-01', to: '2027-02-05' };
  assert.deepEqual(await service.list(range), { ...range, sundays_closed: true, holidays: [] });
  await rejectsWith(service.list({ ...range, to: '2027-02-06' }), 'VALIDATION_ERROR');
  await rejectsWith(service.list({ from: range.to, to: range.from }), 'VALIDATION_ERROR');
  assert.deepEqual(calls, [range]);
});

test('Service ngày lễ: từ chối ngày không tồn tại trước khi mở giao dịch', async () => {
  const service = createHolidaysService({
    transaction: () => assert.fail('Invalid dates must never reach a transaction'),
  });
  await rejectsWith(service.create(1, { date: '2027-02-29', name: 'Ngày lễ thử' }), 'VALIDATION_ERROR');
  await rejectsWith(service.remove('2026-04-31'), 'VALIDATION_ERROR');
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
