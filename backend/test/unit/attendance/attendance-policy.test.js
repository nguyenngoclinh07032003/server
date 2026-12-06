import test from 'node:test';
import assert from 'node:assert/strict';
import {
  crossesMidnight, dayType, durationMinutes, gridRange, officeGeofence, technicianShiftLabel, vnDate,
} from '../../../src/modules/attendance/attendance.policy.js';

test('ngày theo giờ VN; Chủ nhật là ngày lương "sunday"', () => {
  assert.equal(vnDate(new Date('2026-11-16T17:30:00Z')), '2026-11-17', '00:30 sáng VN đã sang ngày mới');
  assert.equal(dayType('2026-11-22'), 'sunday');
  assert.equal(dayType('2026-11-16'), 'weekday');
});

test('ca qua đêm và thời lượng ca', () => {
  assert.equal(crossesMidnight('22:00', '06:00'), true);
  assert.equal(crossesMidnight('08:00', '12:00'), false);
  assert.equal(durationMinutes('08:00', '12:00'), 240);
  assert.equal(durationMinutes('22:00', '06:00'), 480);
  assert.equal(durationMinutes('13:30:00', '17:30:00'), 240, 'nhận cả dạng TIME của Postgres');
});

test('ca thợ: mã CT, tên + giờ theo giờ VN', () => {
  assert.deepEqual(technicianShiftLabel('2026-11-16T01:00:00Z', '2026-11-16T10:00:00Z'),
    { code: 'CT', name: 'Ca thợ 08:00–17:00', startTime: '08:00', endTime: '17:00' });
});

test('vùng văn phòng: trong / ngoài bán kính, trừ sai số GPS có giới hạn; chưa cấu hình = không xét', () => {
  const hq = { latitude: 21.0285, longitude: 105.8542, radiusM: 150 };
  assert.equal(officeGeofence(hq, { latitude: 21.0285, longitude: 105.8542 }).inside, true);
  const far = { latitude: 21.0305, longitude: 105.8542 }; // ~222 m
  assert.equal(officeGeofence(hq, far).inside, false);
  assert.equal(officeGeofence(hq, far, 80).inside, true, 'sai số 80 m');
  assert.equal(officeGeofence(hq, { latitude: 21.04, longitude: 105.8542 }, 5000).inside, false, 'sai số bị giới hạn 100 m');
  assert.deepEqual(officeGeofence(null, far), { configured: false, inside: true, distanceM: null });
});

test('lưới: theo kỳ công nếu có, không thì cả tháng dương lịch', () => {
  assert.deepEqual(gridRange(11, 2026, null), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(gridRange(2, 2028, null), { from: '2028-02-01', to: '2028-02-29' });
  assert.deepEqual(gridRange(11, 2026, { period_start: '2026-10-26', period_end: '2026-11-25' }), { from: '2026-10-26', to: '2026-11-25' });
});
