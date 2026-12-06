import test from 'node:test';
import assert from 'node:assert/strict';
import { noopNotifier } from '../../../src/modules/notifications/notifications.notifier.js';
import { createTechnicianJobsService } from '../../../src/modules/technician-jobs/technician-jobs.service.js';
import { newAddressSchema, updateAddressSchema } from '../../../src/modules/customer-requests/customer-requests.validator.js';
import { distanceMeters } from '../../../src/shared/utils/geo.js';
import { noopDispatch } from '../../../src/modules/dispatch/dispatch.service.js';

// Nhà khách ở Hoàn Kiếm; 0,001 độ vĩ ≈ 111 m.
const HOME = { latitude: 21.0285, longitude: 105.8542 };
const at = (dLat, accuracy = 15) => ({ latitude: HOME.latitude + dLat, longitude: HOME.longitude, location_accuracy: accuracy });

// Việc 3 của thợ 54: đã bấm "đang đến", chưa check-in; tọa độ nhà khách tùy chọn.
function fakeRepo(location = HOME) {
  const req = {
    request_id: '9', request_code: 'REQ-9', request_status: 'ASSIGNED', items: [], quotations: [],
    service_latitude: location ? String(location.latitude) : null, service_longitude: location ? String(location.longitude) : null,
  };
  const visit = { visit_id: '5', request_id: '9', visit_number: '1', visit_status: 'SCHEDULED', request: req };
  const job = { assignment_id: '3', visit_id: '5', technician_id: '54', assignment_status: 'ACTIVE', travel_started_at: new Date(), assigned_at: new Date(), visit };
  return {
    job,
    async findJob(id) { return String(id) === '3' ? job : null; },
    async updateAssignment(_id, f) { Object.assign(job, f); },
    async updateVisit(_id, f) { Object.assign(visit, f); },
    async updateRequest() {},
    async changeRequestStatus({ to }) { req.request_status = to; },
    async upsertTechnicianLocation() { return {}; },
  };
}

const serviceFor = (repo, checkInRadiusM = 200) => createTechnicianJobsService({ dispatch: noopDispatch,
  transaction: (work) => work({}), repository: () => repo, notifier: noopNotifier, checkInRadiusM,
});

test('Check-in: chặn khi xa nhà khách quá bán kính (trừ sai số GPS tối đa 100 m)', async () => {
  assert.ok(Math.abs(distanceMeters(HOME, at(0.001)) - 111) < 1);

  const far = fakeRepo();
  await assert.rejects(serviceFor(far).arrive('54', '3', at(0.003)), (e) => e.status === 409 && e.code === 'TOO_FAR_FROM_CUSTOMER');
  // accuracy rất lớn không lách được: chỉ trừ tối đa 100 m (334 - 100 > 200).
  await assert.rejects(serviceFor(far).arrive('54', '3', at(0.003, 5000)), (e) => e.code === 'TOO_FAR_FROM_CUSTOMER');
  assert.equal(far.job.arrived_at, undefined, 'bị chặn thì chưa ghi check-in');

  // ~211 m, sai số 15 m -> 196 m: trong bán kính.
  const near = fakeRepo();
  const ok = await serviceFor(near).arrive('54', '3', at(0.0019));
  assert.equal(ok.check_in_distance_m, 211);
  assert.ok(near.job.arrived_at);
  assert.deepEqual(ok.job.request.service_location, HOME);
});

test('Check-in: đơn chưa có tọa độ nhà khách hoặc tắt kiểm tra (bán kính 0) thì không chặn', async () => {
  const noLocation = await serviceFor(fakeRepo(null)).arrive('54', '3', at(0.05));
  assert.equal(noLocation.check_in_distance_m, null);
  assert.equal(noLocation.job.request.service_location, null);
  const disabled = await serviceFor(fakeRepo(), 0).arrive('54', '3', at(0.05));
  assert.equal(disabled.check_in_distance_m, null);
});

test('Sổ địa chỉ: latitude/longitude phải gửi cùng nhau, đúng phạm vi; sửa gửi null cả hai để xóa', () => {
  const base = { address_text: '12 Hàng Bạc', contact_name: 'Khách', contact_phone: '0912345678', ward_code: 70 };
  assert.equal(newAddressSchema.safeParse(base).success, true);
  assert.equal(newAddressSchema.safeParse({ ...base, ...HOME }).success, true);
  assert.equal(newAddressSchema.safeParse({ ...base, latitude: 21 }).success, false);
  assert.equal(newAddressSchema.safeParse({ ...base, latitude: 91, longitude: 105 }).success, false);
  assert.equal(newAddressSchema.safeParse({ ...base, latitude: '21', longitude: '105' }).success, false);
  assert.equal(updateAddressSchema.safeParse({ latitude: null, longitude: null }).success, true);
  assert.equal(updateAddressSchema.safeParse({ latitude: null }).success, false);
  assert.equal(updateAddressSchema.safeParse({ latitude: 21, longitude: null }).success, false);
});
