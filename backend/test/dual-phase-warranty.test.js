// Mô hình 2 giai đoạn (cập nhật 27/11/2026):
// - Giai đoạn 1 (FREE_WARRANTY / Tái khám - tái sửa chữa): cố định 3 ngày miễn phí 100%, dịch vụ nào cũng có.
// - Giai đoạn 2 (MEMBERSHIP_SUPPORT / Bảo hành dịch vụ): chỉ đơn có dịch vụ đặt warranty_days > 0; thời hạn theo
//   số ngày bảo hành dịch vụ (request.warranty_days), kèm ưu đãi miễn phí kiểm tra và giảm linh kiện theo hạng lúc nghiệm thu.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REWORK_FREE_DAYS, warrantyFieldsOnAcceptance, warrantyInfo, evaluateWarrantyEligibility, addDaysYmd, toVnClock, warrantiedItems,
} from '../src/modules/customer-requests/warranty-policy.js';
import { buildBill, effectiveRequestType } from '../src/shared/pricing/bill.js';
import { formulas } from '../src/shared/pricing/formulas.js';
import { createBillingOps } from '../src/modules/billing/billing.service.js';
import { createOfficeRecordsService } from '../src/modules/office-records/office-records.service.js';
import { createOfficeReviewsService } from '../src/modules/office-reviews/office-reviews.service.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { createOfficeWarrantiesService } from '../src/modules/office-warranties/office-warranties.service.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';

const at = (ymd, hourVn = 10) => new Date(`${ymd}T${String(hourVn).padStart(2, '0')}:00:00+07:00`);
const original = (over) => ({
  request_id: 1, request_type: 'STANDARD', request_status: 'COMPLETED', request_code: 'REQ-1', warranty_days: 60, ...over,
});

test('Hằng số Giai đoạn 1 tái khám / tái sửa chữa = 3 ngày cho mọi dịch vụ', () => {
  assert.equal(REWORK_FREE_DAYS, 3);
});

test('Nghiệm thu PASSED: mọi dịch vụ có GĐ1 (3 ngày); chỉ dịch vụ có bảo hành mới mở GĐ2 theo số ngày bảo hành dịch vụ', () => {
  // 10:00 ngày 25/11 giờ VN -> bắt đầu ngay 25/11; GĐ1 = 3 ngày (đến 28/11); dịch vụ BH 60 ngày -> GĐ2 hết 24/01/2027.
  const repaired = warrantyFieldsOnAcceptance(original(), { outcome: 'PASSED', acceptedAt: at('2026-11-25'), lifetimePoints: 250 });
  assert.deepEqual(repaired.fields, {
    warranty_start_date: '2026-11-25', warranty_end_date: '2026-11-28',
    membership_tier_code: 'silver', membership_support_days: 60, membership_support_end_date: '2027-01-24',
  });

  // Vệ sinh / bơm ga (dịch vụ không bảo hành): VẪN có GĐ1 (3 ngày tái khám), KHÔNG có GĐ2.
  const cleaning = warrantyFieldsOnAcceptance(original({ warranty_days: null }),
    { outcome: 'PASSED', acceptedAt: at('2026-11-25'), lifetimePoints: 1200 });
  assert.deepEqual(cleaning.service, { warranty_start_date: '2026-11-25', warranty_end_date: '2026-11-28' });
  assert.equal(cleaning.support, null);
  assert.deepEqual(cleaning.fields, { warranty_start_date: '2026-11-25', warranty_end_date: '2026-11-28' });

  // Bảo hành dịch vụ ngắn hơn 3 ngày (vd 2 ngày): hạn cuối vẫn tối thiểu là 3 ngày (max(3, 2)).
  const shortService = warrantyFieldsOnAcceptance(original({ warranty_days: 2 }), { outcome: 'PASSED', acceptedAt: at('2026-11-25') });
  assert.equal(shortService.support.membership_support_end_date, '2026-11-28');

  assert.equal(warrantyFieldsOnAcceptance(original(), { outcome: 'FAILED', acceptedAt: at('2026-11-25') }).fields, null);
  assert.equal(warrantyFieldsOnAcceptance(original({ request_type: 'WARRANTY' }), { outcome: 'PASSED' }).fields, null);
  const again = warrantyFieldsOnAcceptance({ ...original(), ...repaired.fields }, { outcome: 'PASSED', acceptedAt: at('2026-12-01') });
  assert.equal(again.fields, null, 'biên bản PASSED lần sau giữ nguyên');
});

test('Thẻ 2 giai đoạn: PENDING -> FREE_WARRANTY (3 ngày) -> MEMBERSHIP_SUPPORT (số ngày DV) -> EXPIRED; DV không BH chỉ có 3 ngày', () => {
  const row = original({ warranty_start_date: '2026-11-26', warranty_end_date: '2026-11-29', membership_tier_code: 'gold',
    membership_support_days: 90, membership_support_end_date: '2027-02-24' });
  const card = (ymd) => warrantyInfo(row, at(ymd), { inspectionFee: 80000 });

  assert.deepEqual([card('2026-11-25').current_phase, card('2026-11-25').allowed_action], ['PENDING', null]);
  const free = card('2026-11-26');
  assert.deepEqual([free.current_phase, free.allowed_action, free.phase_1.warranty_days, free.phase_1.remaining_days, free.phase_1.is_active, free.phase_2.is_active],
    ['FREE_WARRANTY', 'CLAIM_FREE_REWORK', 3, 3, true, false]);
  assert.deepEqual([free.status, free.expires_at, free.warranty_code], ['EXPIRING_SOON', '2026-11-29', 'BH-REQ-1'],
    'trường cũ = giai đoạn 1 (3 ngày tái khám)');

  const support = card('2026-11-30');
  assert.deepEqual([support.current_phase, support.allowed_action, support.phase_1.is_active, support.phase_2.is_active],
    ['MEMBERSHIP_SUPPORT', 'CLAIM_MEMBER_INSPECTION', false, true]);
  assert.deepEqual([support.phase_2.title, support.phase_2.support_days, support.phase_2.starts_at, support.phase_2.expires_at, support.phase_2.remaining_days],
    ['Bảo hành dịch vụ · Hạng Vàng', 90, '2026-11-30', '2027-02-24', 86]);
  assert.deepEqual(support.phase_2.benefits, [
    'Miễn phí 100% phí kiểm tra tại nhà (trị giá 80.000đ)', 'Giảm 5% phí linh kiện phát sinh nếu có thay mới']);

  const expired = card('2027-02-25');
  assert.deepEqual([expired.current_phase, expired.allowed_action, expired.phase_2.remaining_days], ['EXPIRED', 'BOOK_NEW_REQUEST', 0]);

  // Dịch vụ không bảo hành (vệ sinh): có GĐ1 (3 ngày tái khám), KHÔNG có GĐ2; hết 3 ngày thì EXPIRED.
  const cleaningActive = warrantyInfo(
    original({ warranty_days: null, warranty_start_date: '2026-11-26', warranty_end_date: '2026-11-29' }),
    at('2026-11-27'),
  );
  assert.deepEqual([cleaningActive.current_phase, cleaningActive.allowed_action, cleaningActive.phase_1.warranty_days, cleaningActive.phase_2],
    ['FREE_WARRANTY', 'CLAIM_FREE_REWORK', 3, null]);
  const cleaningExpired = warrantyInfo(
    original({ warranty_days: null, warranty_start_date: '2026-11-26', warranty_end_date: '2026-11-29' }),
    at('2026-11-30'),
  );
  assert.deepEqual([cleaningExpired.current_phase, cleaningExpired.allowed_action, cleaningExpired.phase_2],
    ['EXPIRED', 'BOOK_NEW_REQUEST', null]);
  assert.equal(evaluateWarrantyEligibility(
    original({ warranty_days: null, warranty_start_date: '2026-11-26', warranty_end_date: '2026-11-29' }),
    { now: at('2026-11-27') },
  ).warranty_kind, 'REWORK_FREE');
  assert.equal(evaluateWarrantyEligibility(
    original({ warranty_days: null, warranty_start_date: '2026-11-26', warranty_end_date: '2026-11-29' }),
    { now: at('2026-11-30') },
  ).reason_code, 'WARRANTY_EXPIRED');
});

test('Giai đoạn 2 chỉ bảo hành dịch vụ có đặt warranty_days; danh mục đổi làm không còn dịch vụ nào thì giữ cả đơn', () => {
  const items = [{ service_id: '5', service_name_snapshot: 'Sửa điều hòa' }, { service_id: '6', service_name_snapshot: 'Vệ sinh máy lạnh' }];
  const days = new Map([['5', 90], ['6', null]]);
  assert.deepEqual(warrantiedItems(items, days).map((it) => it.service_id), ['5']);
  assert.deepEqual(warrantiedItems(items, new Map([['5', null], ['6', null]])).map((it) => it.service_id), ['5', '6']);
});

test('Gửi yêu cầu: giai đoạn 1 (3 ngày) -> REWORK_FREE; giai đoạn 2 -> FOLLOW_UP_INSPECTION theo số ngày DV; hết cả hai -> WARRANTY_EXPIRED', () => {
  const row = original({ warranty_start_date: '2026-11-26', warranty_end_date: '2026-11-29', membership_tier_code: 'silver',
    membership_support_days: 60, membership_support_end_date: '2027-01-25' });
  const free = evaluateWarrantyEligibility(row, { now: at('2026-11-27') });
  assert.deepEqual([free.eligible, free.warranty_kind, free.warranty_end_date, free.current_phase],
    [true, 'REWORK_FREE', '2026-11-29', 'FREE_WARRANTY']);

  // Ngày cuối giai đoạn 1 sau 18h00: hết ca tái sửa chữa 3 ngày -> chuyển sang bảo hành dịch vụ từ hôm sau.
  const lateLastDay = evaluateWarrantyEligibility(row, { now: at('2026-11-29', 19) });
  assert.deepEqual([lateLastDay.eligible, lateLastDay.warranty_kind, lateLastDay.available_dates[0]],
    [true, 'FOLLOW_UP_INSPECTION', '2026-11-30']);

  const support = evaluateWarrantyEligibility(row, { now: at('2026-12-10') });
  assert.deepEqual([support.eligible, support.warranty_kind, support.warranty_end_date, support.warranty_days],
    [true, 'FOLLOW_UP_INSPECTION', '2027-01-25', 60]);

  const expired = evaluateWarrantyEligibility(row, { now: at('2027-01-26') });
  assert.deepEqual([expired.eligible, expired.reason_code, expired.current_phase], [false, 'WARRANTY_EXPIRED', 'EXPIRED']);

  // Đơn cũ không có giai đoạn 2: hết hạn giai đoạn 1 là hết.
  const legacy = evaluateWarrantyEligibility(original({ warranty_start_date: '2026-11-26', warranty_end_date: '2026-11-29' }),
    { now: at('2026-12-01') });
  assert.equal(legacy.reason_code, 'WARRANTY_EXPIRED');
});

test('Tiền: bảo hành giai đoạn 2 tính như đơn thường theo báo giá đã duyệt (giảm linh kiện theo hạng), không mất phí kiểm tra', async () => {
  const member = { request_type: 'WARRANTY', warranty_kind: 'FOLLOW_UP_INSPECTION', tier_part_discount_percent: 5, goods_amount: 0 };
  const rework = { request_type: 'WARRANTY', warranty_kind: 'REWORK_FREE', goods_amount: 0 };
  assert.equal(effectiveRequestType(member), 'STANDARD');
  assert.equal(effectiveRequestType(rework), 'WARRANTY');

  const quote = [{ quotation_status: 'APPROVED', quotation_type: 'SUPPLEMENTAL', total_amount: 1200000, items: [
    { item_type: 'MATERIAL', unit_price: 1000000, quantity: 1 }, { item_type: 'LABOR', unit_price: 200000, quantity: 1 }] }];
  const paid = buildBill(formulas, { request: member, quotations: quote });
  assert.equal(paid.tier_part_discount_amount, 50000, 'giảm 5% linh kiện hạng Vàng');
  assert.equal(paid.amount_due, 1150000);
  assert.equal(buildBill(formulas, { request: member, quotations: [] }).amount_due, 0, 'chỉ kiểm tra, không sửa -> 0đ');
  assert.equal(buildBill(formulas, { request: rework, quotations: quote }).amount_due, 0, 'giai đoạn 1 tái sửa chữa miễn phí 100%');

  // Hủy sau khi từ chối báo giá tại nhà: đơn thường mất phí kiểm tra, đơn giai đoạn 2 thì không.
  const repo = { async listApprovedQuotations() { return []; }, async hasRejectedOnSiteQuotation() { return true; } };
  const ops = createBillingOps(repo, { inspectionFee: 80000 });
  assert.equal((await ops.bill({ request_id: 1, request_type: 'STANDARD', request_status: 'CANCELLED_BY_CUSTOMER' })).amount_due, 80000);
  assert.equal((await ops.bill({ ...member, request_id: 2, request_status: 'CANCELLED_BY_CUSTOMER' })).amount_due, 0);
});

test('Biên bản PASSED (văn phòng): mọi dịch vụ mở 3 ngày GĐ1; chỉ dịch vụ có BH mới mở GĐ2 theo số ngày bảo hành DV', async () => {
  const acceptance = async (warrantyDays) => {
    const state = { request: original({ request_id: 5, customer_id: 9, warranty_days: warrantyDays, warranty_start_date: null }), updates: [] };
    const repo = {
      async findRequest() { return { ...state.request }; },
      async finishedAt() { return new Date('2026-11-21T03:00:00Z'); },
      async customerLifetimePoints(customerId) { assert.equal(customerId, 9); return 600; },
      async updateRequest(id, fields) { state.updates.push(fields); Object.assign(state.request, fields); },
      async insertAcceptance(f) { return { acceptance_id: 1, ...f }; },
    };
    const service = createOfficeRecordsService({ transaction: (w) => w({}), repository: () => repo });
    const out = await service.createAcceptance(3, 5, {
      acceptance_outcome: 'PASSED', customer_confirmation_method: 'PAPER', acceptance_date: '2026-11-21T20:00:00Z' });
    return { out, state };
  };

  // Dịch vụ bảo hành 90 ngày, khách 600 điểm (Vàng): GĐ1 3 ngày (22/11 -> 25/11), GĐ2 90 ngày (hết 20/02/2027).
  const repair = await acceptance(90);
  assert.deepEqual(repair.out.warranty_started, { warranty_start_date: '2026-11-22', warranty_end_date: '2026-11-25' });
  assert.deepEqual(repair.out.membership_support_started,
    { membership_tier_code: 'gold', membership_support_days: 90, membership_support_end_date: '2027-02-20' });
  assert.equal(repair.state.updates.length, 1, 'ghi giai đoạn 1 + 2 trong một lần');

  // Dịch vụ không bảo hành (vệ sinh): mở GĐ1 3 ngày, GĐ2 null.
  const cleaning = await acceptance(null);
  assert.deepEqual(cleaning.out.warranty_started, { warranty_start_date: '2026-11-22', warranty_end_date: '2026-11-25' });
  assert.equal(cleaning.out.membership_support_started, null);
  assert.equal(cleaning.state.updates.length, 1);
});

test('Duyệt bảo hành trong giai đoạn 2 không phải duyệt ngoại lệ; hết cả giai đoạn 2 thì có cảnh báo', async () => {
  const today = toVnClock(new Date()).ymd;
  const run = async (supportEnd) => {
    const rows = {
      1: original({ warranty_start_date: addDaysYmd(today, -40), warranty_end_date: addDaysYmd(today, -37),
        membership_tier_code: 'silver', membership_support_days: 60, membership_support_end_date: supportEnd }),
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
    return service.decideWarranty(3, 2, { decision: 'APPROVED', note: 'Khách báo máy kêu to' });
  };
  assert.equal((await run(addDaysYmd(today, 20))).warning, undefined);
  assert.equal((await run(addDaysYmd(today, -1))).warning, 'APPROVED_OUT_OF_WARRANTY');
});

test('Khách gửi yêu cầu: GĐ1 giữ toàn bộ dịch vụ (gồm vệ sinh); GĐ2 chỉ giữ dịch vụ có bảo hành', async () => {
  const today = toVnClock(new Date()).ymd;
  const makeRepo = (warrantyEnd, supportEnd) => {
    const rows = [original({ request_id: '1', customer_id: '1', request_code: 'REQ-100',
      warranty_start_date: addDaysYmd(today, -10), warranty_end_date: warrantyEnd,
      membership_tier_code: 'gold', membership_support_days: 90, membership_support_end_date: supportEnd,
      service_address_snapshot: '12 Đường Thử, Hà Nội', contact_name_snapshot: 'Khách Thử', contact_phone_snapshot: '0900000000',
      items: [{ service_id: '5', service_name_snapshot: 'Sửa điều hòa', selected_price: 500000, quantity: 1 },
        { service_id: '6', service_name_snapshot: 'Vệ sinh máy lạnh', selected_price: 200000, quantity: 1 }],
      status_history: [], visits: [] })];
    return {
      rows,
      repo: {
        // Sửa điều hòa bảo hành 90 ngày, vệ sinh không bảo hành.
        async findServiceWarrantyDays() { return new Map([['5', 90], ['6', null]]); },
        async findOrCreateCustomer() { return { customer_id: '1', user_id: '10' }; },
        async lockRequest() {},
        async findRequestById(id) { return rows.find((r) => String(r.request_id) === String(id)) ?? null; },
        async findOpenWarrantyOf() { return null; },
        async countWarrantyClaims() { return 0; },
        async insertServiceRequest({ request, items, visit, history }) {
          rows.push({ request_id: String(rows.length + 1), ...request, items, visits: [visit], status_history: [history] });
          return String(rows.length);
        },
      },
    };
  };

  // GĐ1 (tái khám 3 ngày): giữ cả sửa điều hòa lẫn vệ sinh.
  const phase1 = makeRepo(addDaysYmd(today, 2), addDaysYmd(today, 40));
  const svc1 = createCustomerRequestsService({
    repository: () => phase1.repo, transaction: async (w) => w({}), notifier: noopNotifier, dispatch: noopDispatch });
  const out1 = await svc1.requestWarranty('10', '1', { issue_description: 'Kiểm tra lại sau 1 ngày' });
  assert.deepEqual([phase1.rows[1].warranty_kind, out1.eligibility.current_phase], ['REWORK_FREE', 'FREE_WARRANTY']);
  assert.deepEqual(phase1.rows[1].items.map((it) => it.service_name_snapshot), ['Sửa điều hòa', 'Vệ sinh máy lạnh'],
    'GĐ1 dịch vụ nào cũng có tái khám/tái sửa chữa');

  // GĐ2 (bảo hành dịch vụ): chỉ giữ Sửa điều hòa (có bảo hành), bỏ Vệ sinh.
  const phase2 = makeRepo(addDaysYmd(today, -7), addDaysYmd(today, 40));
  const svc2 = createCustomerRequestsService({
    repository: () => phase2.repo, transaction: async (w) => w({}), notifier: noopNotifier, dispatch: noopDispatch });
  const out2 = await svc2.requestWarranty('10', '1', { issue_description: 'Máy lạnh kêu to' });
  const created2 = phase2.rows[1];
  assert.deepEqual([created2.request_type, created2.warranty_kind, created2.customer_tier_code, created2.tier_part_discount_percent],
    ['WARRANTY', 'FOLLOW_UP_INSPECTION', 'gold', 5]);
  assert.deepEqual(created2.items.map((it) => [it.service_name_snapshot, it.notes]), [['Sửa điều hòa', 'Kiểm tra hỗ trợ thành viên']],
    'GĐ2 chỉ bảo hành dịch vụ có bảo hành, bỏ vệ sinh');
  assert.deepEqual([out2.eligibility.warranty_kind, out2.eligibility.current_phase, out2.request.warranty_kind],
    ['FOLLOW_UP_INSPECTION', 'MEMBERSHIP_SUPPORT', 'FOLLOW_UP_INSPECTION']);
});

test('Sổ thẻ bảo hành văn phòng: lọc theo giai đoạn (ngày VN), mỗi dòng kèm thẻ 2 giai đoạn; phase lạ -> 400', async () => {
  const calls = [];
  const service = createOfficeWarrantiesService({
    now: () => at('2026-11-30'),
    repository: () => ({
      async list(args) {
        calls.push(args);
        return { total: 1, rows: [original({ request_id: '7', customer_id: '3', contact_name_snapshot: 'Khách Thử',
          contact_phone_snapshot: '0900000000', warranty_start_date: '2026-11-26', warranty_end_date: '2026-11-29',
          membership_tier_code: 'silver', membership_support_days: 60, membership_support_end_date: '2027-01-25' })] };
      },
    }),
  });
  const page = await service.list({ phase: 'MEMBERSHIP_SUPPORT', search: 'REQ', limit: '10' });
  assert.deepEqual(calls[0], { phase: 'MEMBERSHIP_SUPPORT', search: 'REQ', page: 1, limit: 10, today: '2026-11-30' });
  assert.deepEqual(page.pagination, { page: 1, limit: 10, total: 1, totalPages: 1 });
  assert.deepEqual([page.items[0].request_id, page.items[0].contact_name, page.items[0].warranty.current_phase],
    [7, 'Khách Thử', 'MEMBERSHIP_SUPPORT']);
  await assert.rejects(service.list({ phase: 'LATER' }), { code: 'VALIDATION_ERROR' });
});
