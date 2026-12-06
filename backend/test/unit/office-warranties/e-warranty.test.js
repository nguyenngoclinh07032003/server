// Bảo hành điện tử (22/11/2026): số ngày theo dịch vụ (không đặt = không bảo hành), bắt đầu từ biên bản nghiệm thu PASSED,
// mã BH-<mã đơn gốc>, thẻ bảo hành trong chi tiết đơn của văn phòng, cảnh báo duyệt bảo hành khi đơn gốc đã hết hạn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { warrantyDaysForServices, warrantyInfo, warrantyCodeOf, evaluateWarrantyEligibility } from '../../../src/modules/customer-requests/warranty-policy.js';
import { createOfficeRecordsService } from '../../../src/modules/office-records/office-records.service.js';
import { createOfficeReviewsService } from '../../../src/modules/office-reviews/office-reviews.service.js';
import { noopNotifier } from '../../../src/modules/notifications/notifications.notifier.js';
import { createOfficeRequestsService } from '../../../src/modules/office-requests/office-requests.service.js';

test('Chi tiết đơn văn phòng: đơn bảo hành kèm original_warranty, chỉ đọc gọn cột bảo hành của đơn gốc', async () => {
  const detail = (over) => ({ request_id: 2, request_code: 'BH-REQ-1', request_type: 'WARRANTY', request_status: 'WARRANTY_PENDING',
    original_request_id: 1, items: [], visits: [], quotations: [], status_history: [], ...over });
  const lightCalls = [];
  const service = createOfficeRequestsService({
    customerRepository: () => ({ async findRequestById(id) { return String(id) === '2' ? detail() : null; } }),
    repository: () => ({
      async findWarrantyFields(id) {
        lightCalls.push(String(id));
        return { request_id: 1, request_code: 'REQ-1', request_type: 'STANDARD', warranty_days: 60,
          warranty_start_date: '2026-11-01', warranty_end_date: '2026-12-31' };
      },
    }),
  });
  const { request } = await service.getRequest('2');
  assert.equal(request.warranty, null, 'đơn bảo hành không có thẻ riêng');
  assert.equal(request.original_warranty.warranty_code, 'BH-REQ-1');
  assert.equal(request.original_warranty.expires_at, '2026-12-31');
  assert.deepEqual(lightCalls, ['1']);
});

test('Số ngày bảo hành của đơn = lớn nhất trong các dịch vụ có bảo hành; không dịch vụ nào có -> null', () => {
  assert.equal(warrantyDaysForServices([{ warranty_days: null }, { warranty_days: 90 }, { warranty_days: 30 }]), 90);
  assert.equal(warrantyDaysForServices([{ warranty_days: null }, {}]), null, 'vệ sinh / bơm ga: không bảo hành');
  assert.equal(warrantyCodeOf('REQ-123'), 'BH-REQ-123');
});

test('Thẻ bảo hành: NO_WARRANTY / NONE / VALID / EXPIRING_SOON (<= 7 ngày) / OUT_OF_WARRANTY theo ngày VN', () => {
  const now = new Date('2026-11-22T03:00:00Z'); // 10:00 ngày 22/11 giờ VN
  const req = (over) => ({ request_type: 'STANDARD', request_code: 'REQ-1', warranty_days: 30,
    warranty_start_date: '2026-11-01', warranty_end_date: '2026-12-01', ...over });

  assert.equal(warrantyInfo(req({ request_type: 'WARRANTY' }), now), null, 'đơn bảo hành không có thẻ riêng');
  // Dịch vụ nào cũng có GĐ1 (tái khám 3 ngày) -> trước nghiệm thu là NONE kèm warranty_days = 3.
  const noServiceWarranty = warrantyInfo(req({ warranty_days: null, warranty_start_date: null, warranty_end_date: null }), now);
  // Đặc tả 01/12/2026: dịch vụ không bảo hành -> không có thẻ bảo hành (warranty = null).
  assert.equal(noServiceWarranty, null);
  const pending = warrantyInfo(req({ warranty_start_date: null, warranty_end_date: null }), now);
  assert.deepEqual([pending.status, pending.warranty_code, pending.warranty_days], ['NONE', 'BH-REQ-1', 30],
    'trường chính = số ngày bảo hành dịch vụ (đặc tả 01/12/2026)');

  const valid = warrantyInfo(req(), now);
  assert.deepEqual([valid.status, valid.remaining_days, valid.starts_at, valid.expires_at, valid.warranty_code],
    ['VALID', 9, '2026-11-01', '2026-12-01', 'BH-REQ-1']);
  // Hạn bảo hành dịch vụ = ngày bắt đầu + warranty_days (30), không theo hạn GĐ1 3 ngày.
  assert.equal(warrantyInfo(req({ warranty_start_date: '2026-10-30' }), now).status, 'EXPIRING_SOON', 'còn 7 ngày');
  assert.equal(warrantyInfo(req({ warranty_start_date: '2026-10-23' }), now).remaining_days, 0, 'hôm nay là ngày cuối: vẫn còn hạn');
  const expired = warrantyInfo(req({ warranty_start_date: '2026-10-18' }), now);
  assert.deepEqual([expired.status, expired.remaining_days], ['OUT_OF_WARRANTY', -5]);
});

test('Ngày nghiệm thu (bảo hành hiệu lực ngay ngày nghiệm thu, từ 01/12/2026): thẻ VALID, gửi yêu cầu bảo hành được; chưa nghiệm thu thì chưa', () => {
  const now = new Date('2026-11-22T03:00:00Z'); // 10:00 ngày 22/11 giờ VN = ngày nghiệm thu
  const req = { request_id: 1, request_type: 'STANDARD', request_status: 'COMPLETED', request_code: 'REQ-1', warranty_days: 30,
    warranty_start_date: '2026-11-22', warranty_end_date: '2026-12-22' };
  const card = warrantyInfo(req, now);
  assert.deepEqual([card.status, card.starts_at, card.expires_at, card.remaining_days], ['VALID', '2026-11-22', '2026-12-22', 30]);
  assert.equal(evaluateWarrantyEligibility(req, { now }).eligible, true, 'ngay ngày nghiệm thu đã gửi được');
  const notAccepted = { ...req, warranty_start_date: null, warranty_end_date: null };
  assert.equal(warrantyInfo(notAccepted, now).status, 'NONE');
  const check = evaluateWarrantyEligibility(notAccepted, { now });
  assert.deepEqual([check.eligible, check.reason_code], [false, 'WARRANTY_NOT_STARTED']);
});

function recordsRepo(request) {
  const state = { request: { ...request }, records: [], updates: [] };
  return {
    state,
    async findRequest() { return { ...state.request }; },
    // Thợ sửa xong lúc 10:00 ngày 21/11 giờ VN.
    async finishedAt() { return new Date('2026-11-21T03:00:00Z'); },
    async updateRequest(id, fields) { state.updates.push(fields); Object.assign(state.request, fields); },
    async insertAcceptance(f) { const r = { acceptance_id: state.records.length + 1, ...f }; state.records.push(r); return r; },
    async findAcceptance(id) { return state.records.find((r) => String(r.acceptance_id) === String(id)) ?? null; },
    async updateAcceptance(id, f) { const r = state.records.find((x) => x.acceptance_id === id); Object.assign(r, f); return { ...r }; },
  };
}

const finished = { request_id: 5, request_code: 'REQ-5', request_status: 'COMPLETED', request_type: 'STANDARD', warranty_days: 90, warranty_start_date: null };
const passed = { acceptance_outcome: 'PASSED', customer_confirmation_method: 'PAPER', acceptance_date: '2026-11-21T20:00:00Z' };

test('Biên bản nghiệm thu PASSED đầu tiên bắt đầu GĐ1 (3 ngày) + GĐ2 (theo số ngày DV); lần sau giữ nguyên', async () => {
  const repo = recordsRepo(finished);
  const service = createOfficeRecordsService({ transaction: (w) => w({}), repository: () => repo });

  const failed = await service.createAcceptance(3, 5, { ...passed, acceptance_outcome: 'FAILED' });
  assert.equal(failed.warranty_started, null, 'FAILED không bắt đầu bảo hành');

  // 20:00 UTC ngày 21/11 = 03:00 ngày 22/11 giờ VN -> hiệu lực ngay 22/11 (GĐ1 3 ngày -> 25/11; GĐ2 90 ngày -> 20/02/2027).
  const first = await service.createAcceptance(3, 5, passed);
  assert.deepEqual(first.warranty_started, { warranty_start_date: '2026-11-22', warranty_end_date: '2026-11-25' });
  assert.deepEqual(first.membership_support_started,
    { membership_tier_code: 'member', membership_support_days: 90, membership_support_end_date: '2027-02-20' });
  assert.equal(repo.state.request.warranty_start_date, '2026-11-22');

  const again = await service.createAcceptance(3, 5, { ...passed, acceptance_date: '2026-11-21T23:00:00Z' });
  assert.equal(again.warranty_started, null);
  assert.equal(repo.state.updates.length, 1, 'không ghi đè ngày bảo hành đã có');
});

test('Ngày nghiệm thu trước ngày sửa xong bị chặn (so theo ngày VN); cùng ngày thì được', async () => {
  const repo = recordsRepo(finished);
  const service = createOfficeRecordsService({ transaction: (w) => w({}), repository: () => repo });
  await assert.rejects(() => service.createAcceptance(3, 5, { ...passed, acceptance_date: '2026-11-20T10:00:00Z' }),
    (e) => e.code === 'VALIDATION_ERROR' && e.details[0].field === 'acceptance_date');
  assert.equal(repo.state.records.length, 0, 'không ghi biên bản');
  // 00:30 ngày 21/11 giờ VN: cùng ngày sửa xong (sớm hơn giờ sửa xong) vẫn nhận.
  const sameDay = await service.createAcceptance(3, 5, { ...passed, acceptance_date: '2026-11-20T17:30:00Z' });
  assert.equal(sameDay.warranty_started.warranty_start_date, '2026-11-21');
  await assert.rejects(() => service.updateAcceptance(5, 1, { acceptance_date: '2026-10-01T03:00:00Z' }),
    (e) => e.code === 'VALIDATION_ERROR');

  // Biên bản FAILED cũ (tạo trước khi có luật này) mang ngày 01/10: đổi sang PASSED cũng bị chặn.
  const legacy = recordsRepo(finished);
  legacy.state.records.push({ acceptance_id: 9, request_id: 5, acceptance_outcome: 'FAILED', acceptance_date: new Date('2026-10-01T03:00:00Z') });
  const legacyService = createOfficeRecordsService({ transaction: (w) => w({}), repository: () => legacy });
  await assert.rejects(() => legacyService.updateAcceptance(5, 9, { acceptance_outcome: 'PASSED' }),
    (e) => e.code === 'VALIDATION_ERROR' && e.details[0].field === 'acceptance_date');
  assert.equal(legacy.state.updates.length, 0, 'không kích hoạt bảo hành');
  // Chỉ sửa ghi chú (không đổi kết quả) thì không kiểm tra lại ngày cũ.
  assert.ok(await legacyService.updateAcceptance(5, 9, { notes: 'Bổ sung ghi chú' }));
});

test('Sửa biên bản FAILED -> PASSED cũng bắt đầu GĐ1 (3 ngày); đơn không có dịch vụ được bảo hành thì không mở GĐ2', async () => {
  const repo = recordsRepo(finished);
  const service = createOfficeRecordsService({ transaction: (w) => w({}), repository: () => repo });
  await service.createAcceptance(3, 5, { ...passed, acceptance_outcome: 'FAILED' });
  const fixed = await service.updateAcceptance(5, 1, { acceptance_outcome: 'PASSED' });
  assert.equal(fixed.warranty_started.warranty_start_date.length, 10);

  const noWarranty = recordsRepo({ ...finished, warranty_days: null });
  const service2 = createOfficeRecordsService({ transaction: (w) => w({}), repository: () => noWarranty });
  const res2 = await service2.createAcceptance(3, 5, passed);
  assert.equal(res2.warranty_started, null);
  assert.equal(res2.membership_support_started, null);
  assert.equal(noWarranty.state.updates.length, 0);
});

test('Duyệt bảo hành khi đơn gốc đã hết hạn: vẫn duyệt được, trả warning APPROVED_OUT_OF_WARRANTY', async () => {
  const rows = {
    1: { request_id: 1, request_code: 'REQ-1', request_type: 'STANDARD', request_status: 'COMPLETED', warranty_days: 30,
      warranty_start_date: '2026-01-01', warranty_end_date: '2026-01-31' },
    2: { request_id: 2, request_code: 'BH-REQ-1', request_type: 'WARRANTY', request_status: 'WARRANTY_PENDING', original_request_id: 1 },
  };
  const repo = {
    async findRequest(id) { return rows[id] ? { ...rows[id] } : null; },
    async changeStatus({ requestId, to }) { rows[requestId].request_status = to; },
    async cancelScheduledVisits() {},
  };
  const service = createOfficeReviewsService({
    transaction: (w) => w({}), repository: () => repo, notifier: () => noopNotifier(),
    dispatch: () => ({ async autoAssign() { return { assigned: false }; } }),
  });
  const result = await service.decideWarranty(3, 2, { decision: 'APPROVED', note: 'Duyệt ngoại lệ theo chỉ đạo quản lý' });
  assert.deepEqual(result, { request_id: 2, request_status: 'RECEIVED', warning: 'APPROVED_OUT_OF_WARRANTY' });
});
