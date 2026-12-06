// App 77504ee: hiện "Khách hạng Vàng · BH 90 ngày" ở việc của thợ và "Bảo hành 90 ngày · Hạng Vàng" ở đơn của khách.
// App đọc customer_tier_code + customer_tier_label|customer_tier_name + warranty_days/start/end trong request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tierNameOf, LOYALTY_TIERS } from '../../../src/shared/constants/loyalty.js';
import { toCustomerRequestDetail, toCustomerRequestSummary } from '../../../src/modules/customer-requests/customer-requests.mapper.js';
import { toTechnicianJob } from '../../../src/modules/technician-jobs/technician-jobs.mapper.js';

test('tierNameOf: mã hạng -> tên tiếng Việt; mã lạ / null -> null', () => {
  assert.deepEqual(LOYALTY_TIERS.map((t) => tierNameOf(t.tier_code)), ['Thành viên', 'Bạc', 'Vàng', 'Kim cương']);
  assert.equal(tierNameOf(null), null);
  assert.equal(tierNameOf(undefined), null);
  assert.equal(tierNameOf('platinum'), null);
});

test('Đơn của khách: có customer_tier_name cạnh customer_tier_code (danh sách + chi tiết)', () => {
  const row = {
    request_id: 5, request_code: 'HRM1', request_status: 'COMPLETED', customer_tier_code: 'gold',
    warranty_days: 90, warranty_start_date: '2026-11-22', warranty_end_date: '2027-02-20', items: [],
  };
  for (const out of [toCustomerRequestSummary(row), toCustomerRequestDetail(row)]) {
    assert.deepEqual(
      [out.customer_tier_code, out.customer_tier_name, out.warranty_days, out.warranty_start_date, out.warranty_end_date],
      ['gold', 'Vàng', 90, '2026-11-22', '2027-02-20'],
    );
  }
  assert.equal(toCustomerRequestSummary({ ...row, customer_tier_code: null }).customer_tier_name, null);
});

test('Việc của thợ: request có hạng khách + bảo hành; đơn cũ không có thì null (không lỗi)', () => {
  const job = (req) => toTechnicianJob({
    assignment_id: 40, assignment_status: 'ACTIVE',
    visit: { visit_id: 900, request: { request_id: 5, request_code: 'HRM1', request_status: 'IN_PROGRESS', items: [], ...req } },
  });
  const r = job({ customer_tier_code: 'diamond', warranty_days: 120, warranty_start_date: '2026-11-22', warranty_end_date: '2027-03-22' }).request;
  assert.deepEqual(
    [r.customer_tier_code, r.customer_tier_name, r.warranty_days, r.warranty_start_date, r.warranty_end_date],
    ['diamond', 'Kim cương', 120, '2026-11-22', '2027-03-22'],
  );
  const old = job({}).request;
  assert.deepEqual(
    [old.customer_tier_code, old.customer_tier_name, old.warranty_days, old.warranty_start_date, old.warranty_end_date],
    [null, null, null, null, null],
  );
});
