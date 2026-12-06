// Ngày / giờ theo giờ Việt Nam (+07:00) ở ranh giới nửa đêm, qua tháng, qua năm: mọi nơi tính phải cho cùng kết quả.
import test from 'node:test';
import assert from 'node:assert/strict';
import { vnYmd } from '../../../src/shared/utils/vn-date.js';
import { vnDate, vnClock } from '../../../src/modules/attendance/attendance.policy.js';
import { toVnClock } from '../../../src/modules/customer-requests/warranty-policy.js';
import { vnDay } from '../../../src/modules/reports/reports.service.js';
import { vnTime } from '../../../src/modules/notifications/work-notices.js';
import { createSchedulerService } from '../../../src/modules/scheduler/scheduler.service.js';

// [thời điểm UTC, ngày VN, giờ VN HH:mm, "HH:mm dd/MM" VN]
const CASES = [
  ['2026-11-30T16:59:59.999Z', '2026-11-30', '23:59', '23:59 30/11'],
  ['2026-11-30T17:00:00.000Z', '2026-12-01', '00:00', '00:00 01/12'],
  ['2026-12-31T16:59:00.000Z', '2026-12-31', '23:59', '23:59 31/12'],
  ['2026-12-31T17:00:00.000Z', '2027-01-01', '00:00', '00:00 01/01'],
  ['2028-02-28T17:30:00.000Z', '2028-02-29', '00:30', '00:30 29/02'],
  ['2026-11-25T01:05:00.000Z', '2026-11-25', '08:05', '08:05 25/11'],
];

test('Ngày VN: vnYmd, vnDate (chấm công), vnDay (báo cáo), toVnClock (bảo hành) cho cùng ngày ở ranh giới', () => {
  for (const [utc, ymd] of CASES) {
    const at = new Date(utc);
    assert.equal(vnYmd(at), ymd, `vnYmd ${utc}`);
    assert.equal(vnDate(at), ymd, `vnDate ${utc}`);
    assert.equal(vnDay(at.getTime()), ymd, `vnDay ${utc}`);
    assert.equal(toVnClock(at).ymd, ymd, `toVnClock ${utc}`);
  }
});

test('Giờ VN: vnClock (chấm công), toVnClock (bảo hành), vnTime (thông báo) ở ranh giới', () => {
  for (const [utc, , hm, text] of CASES) {
    const at = new Date(utc);
    assert.equal(vnClock(at), hm, `vnClock ${utc}`);
    const [h, m] = hm.split(':').map(Number);
    const vn = toVnClock(at);
    assert.equal(vn.minutes, h * 60 + m, `toVnClock.minutes ${utc}`);
    assert.equal(vn.hour, h + m / 60, `toVnClock.hour ${utc}`);
    assert.equal(vnTime(at), text, `vnTime ${utc}`);
    assert.equal(vnTime(utc), text, 'vnTime nhận cả chuỗi ISO');
  }
});

test('Nhắc hạn bảo hành: chưa tới 08:30 giờ VN thì không chạy, từ 08:30 thì chạy', async () => {
  let asked = 0;
  const scheduler = createSchedulerService({
    transaction: (work) => work({}),
    repository: () => ({ async expiringWarranties() { asked += 1; return []; } }),
  });
  assert.equal(await scheduler.jobs.notifyExpiringWarranties(new Date('2026-11-25T01:29:59.999Z')), 0);
  assert.equal(asked, 0, '08:29:59 VN chưa chạy');
  await scheduler.jobs.notifyExpiringWarranties(new Date('2026-11-25T01:30:00.000Z'));
  assert.equal(asked, 1, '08:30 VN thì chạy');
  await scheduler.jobs.notifyExpiringWarranties(new Date('2026-11-25T16:59:59.000Z'));
  assert.equal(asked, 2, '23:59 VN vẫn chạy');
  assert.equal(await scheduler.jobs.notifyExpiringWarranties(new Date('2026-11-25T17:00:00.000Z')), 0, '00:00 VN hôm sau: chưa tới giờ');
  assert.equal(asked, 2);
});
