// Kiểm thử toàn diện quy trình bảo hành: pre-check eligibility, đặt lịch theo ca/giờ VN,
// quy tắc biên ngày cuối 18h00 VN và cronjob nhắc hết hạn bảo hành D-7 / D-3 / D-1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import {
  addDaysYmd,
  availableSlotsForDate,
  evaluateWarrantyEligibility,
  parseSlotRangeUtc,
  toVnClock,
  warrantySlotsForDate,
} from '../src/modules/customer-requests/warranty-policy.js';
import { createSchedulerService } from '../src/modules/scheduler/scheduler.service.js';

const TOKEN = 'a1'.repeat(32);
const sessionService = {
  async authenticate(t) {
    if (t === TOKEN) return { user_id: '10', role: { role_code: 'CUSTOMER' } };
    throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
  },
};

async function start(services) {
  const server = createApp({ sessionService, ...services }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

const noTx = async (work) => work({});

function makeWarrantyRepo({ endYmd, startYmd, status = 'COMPLETED', type = 'STANDARD', openWarranty = null } = {}) {
  const rows = [
    {
      request_id: '1',
      request_code: 'REQ-100',
      customer_id: '1',
      request_type: type,
      request_status: status,
      warranty_days: 30,
      warranty_start_date: startYmd,
      warranty_end_date: endYmd,
      service_address_snapshot: '12 Nguyễn Trãi, Hà Nội',
      contact_name_snapshot: 'Nguyễn Văn A',
      contact_phone_snapshot: '0901234567',
      items: [{ service_id: '5', service_name_snapshot: 'Sửa điều hòa', selected_price: 500000, quantity: 1 }],
      status_history: [{ new_status: status, changed_at: new Date(`${startYmd}T02:00:00Z`).toISOString() }],
      visits: [],
    },
  ];
  return {
    async findOrCreateCustomer() {
      return { customer_id: '1', user_id: '10', lifetime_points: 100 };
    },
    async lockRequest() {},
    async findRequestById(id) {
      return rows.find((r) => String(r.request_id) === String(id)) || null;
    },
    async findOpenWarrantyOf() {
      return openWarranty;
    },
    async countWarrantyClaims() {
      return 0;
    },
    async insertServiceRequest({ request, items, visit, history }) {
      const id = String(rows.length + 1);
      rows.push({
        request_id: id,
        ...request,
        items,
        visits: [visit],
        status_history: [history],
      });
      return id;
    },
  };
}

test('TC-01..TC-03: warranty-policy evaluates active, final day before 18:00, and final day after 18:00 VN', () => {
  const original = {
    request_id: '1',
    request_type: 'STANDARD',
    request_status: 'COMPLETED',
    warranty_days: 30,
    warranty_start_date: '2026-10-01',
    warranty_end_date: '2026-10-31',
    status_history: [{ new_status: 'COMPLETED', changed_at: '2026-10-01T03:00:00Z' }],
  };

  // TC-01: Active warranty (2026-10-20 10:00 VN = 03:00 UTC)
  const active = evaluateWarrantyEligibility(original, { now: new Date('2026-10-20T03:00:00Z') });
  assert.equal(active.eligible, true);
  assert.equal(active.is_final_day, false);
  assert.equal(active.days_remaining, 12);
  assert.equal(active.server_today, '2026-10-20');
  assert.equal(active.max_selectable_date, '2026-10-27');
  assert.equal(active.available_dates.length, 8);
  assert.deepEqual(active.available_slots_today, ['12h00 - 14h00', '14h00 - 16h00', '16h00 - 18h00', '18h00 - 20h00']);

  // TC-02: Final day at 10:00 VN (03:00 UTC) -> eligible, locked to today only
  const finalDayMorning = evaluateWarrantyEligibility(original, { now: new Date('2026-10-31T03:00:00Z') });
  assert.equal(finalDayMorning.eligible, true);
  assert.equal(finalDayMorning.is_final_day, true);
  assert.equal(finalDayMorning.days_remaining, 1);
  assert.deepEqual(finalDayMorning.available_dates, ['2026-10-31']);
  assert.equal(finalDayMorning.max_selectable_date, '2026-10-31');

  // TC-03: Final day at 18:05 VN (11:05 UTC) -> WARRANTY_FINAL_DAY_CUTOFF + retention voucher
  const finalDayEvening = evaluateWarrantyEligibility(original, { now: new Date('2026-10-31T11:05:00Z') });
  assert.equal(finalDayEvening.eligible, false);
  assert.equal(finalDayEvening.reason_code, 'WARRANTY_FINAL_DAY_CUTOFF');
  assert.equal(finalDayEvening.retention_voucher.code, 'TRIAN15');
  assert.ok(finalDayEvening.support_hotline);

  // Expired next day
  const expired = evaluateWarrantyEligibility(original, { now: new Date('2026-11-01T00:00:00Z') });
  assert.equal(expired.eligible, false);
  assert.equal(expired.reason_code, 'WARRANTY_EXPIRED');

  // 30-min lead time check: at 07:35 VN (00:35 UTC), 08h00 - 10h00 is blocked (<30m), 10h00 - 12h00+ is allowed
  const slotsAt0735 = availableSlotsForDate('2026-10-20', new Date('2026-10-20T00:35:00Z'));
  assert.deepEqual(slotsAt0735, ['10h00 - 12h00', '12h00 - 14h00', '14h00 - 16h00', '16h00 - 18h00', '18h00 - 20h00']);

  // Slot UTC conversion check (VN UTC+7)
  const { scheduled_start, scheduled_end } = parseSlotRangeUtc('2026-10-20', '08h00 - 10h00');
  assert.equal(scheduled_start.toISOString(), '2026-10-20T01:00:00.000Z');
  assert.equal(scheduled_end.toISOString(), '2026-10-20T03:00:00.000Z');
});

test('Ngày hết hạn bảo hành chỉ nhận ca BẮT ĐẦU trước 18h00 (khớp app), cả khi đặt trước', () => {
  const original = {
    request_id: '1',
    request_type: 'STANDARD',
    request_status: 'COMPLETED',
    warranty_days: 30,
    warranty_start_date: '2026-10-01',
    warranty_end_date: '2026-10-31',
    status_history: [{ new_status: 'COMPLETED', changed_at: '2026-10-01T03:00:00Z' }],
  };
  const ALL = ['08h00 - 10h00', '10h00 - 12h00', '12h00 - 14h00', '14h00 - 16h00', '16h00 - 18h00', '18h00 - 20h00'];

  // Ngày cuối 10:00 VN: còn 12h, 14h, 16h; không có 18h00 - 20h00.
  const morning = evaluateWarrantyEligibility(original, { now: new Date('2026-10-31T03:00:00Z') });
  assert.equal(morning.eligible, true);
  assert.deepEqual(morning.available_slots_today, ['12h00 - 14h00', '14h00 - 16h00', '16h00 - 18h00']);

  // 15:30 VN: ca 16h00 vừa đủ báo trước 30 phút -> vẫn đặt được.
  const at1530 = evaluateWarrantyEligibility(original, { now: new Date('2026-10-31T08:30:00Z') });
  assert.equal(at1530.eligible, true);
  assert.deepEqual(at1530.available_slots_today, ['16h00 - 18h00']);
  assert.deepEqual(at1530.available_dates, ['2026-10-31']);

  // 15:31 -> 17:59 VN: chỉ còn ca 18h (không nhận ngày cuối) -> hết hạn đặt, giống app.
  for (const iso of ['2026-10-31T08:31:00Z', '2026-10-31T10:59:00Z']) {
    const r = evaluateWarrantyEligibility(original, { now: new Date(iso) });
    assert.equal(r.eligible, false, iso);
    assert.equal(r.reason_code, 'WARRANTY_FINAL_DAY_CUTOFF', iso);
    assert.match(r.message, /không còn ca/, iso);
    assert.equal(r.retention_voucher.code, 'TRIAN15');
  }
  assert.match(evaluateWarrantyEligibility(original, { now: new Date('2026-10-31T11:05:00Z') }).message, /sau 18h00/);

  // Đặt trước (28/10 10:00 VN): ngày 31/10 chọn được nhưng không có ca 18h; ngày 30/10 vẫn có ca 18h.
  const ahead = new Date('2026-10-28T03:00:00Z');
  const aheadElig = evaluateWarrantyEligibility(original, { now: ahead });
  assert.deepEqual(aheadElig.available_dates, ['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31']);
  assert.deepEqual(warrantySlotsForDate('2026-10-31', '2026-10-31', ahead), ALL.slice(0, 5));
  assert.deepEqual(warrantySlotsForDate('2026-10-30', '2026-10-31', ahead), ALL);
  assert.deepEqual(warrantySlotsForDate('2026-11-01', '2026-10-31', ahead), [], 'quá hạn bảo hành');
  assert.deepEqual(warrantySlotsForDate('2026-10-27', '2026-10-31', ahead), [], 'ngày đã qua');

  // Ngày thường sau 17:30 VN: hôm nay hết ca -> bắt đầu từ ngày mai (không đổi).
  const evening = evaluateWarrantyEligibility(original, { now: new Date('2026-10-20T10:45:00Z') });
  assert.equal(evening.available_dates[0], '2026-10-21');
  assert.deepEqual(evening.available_slots_today, []);
});

test('POST /warranty: ngày hết hạn chọn ca 18h00 - 20h00 bị từ chối, ca 16h00 - 18h00 được nhận', async () => {
  const todayVn = toVnClock(new Date()).ymd;
  const endYmd = addDaysYmd(todayVn, 3);
  const repo = makeWarrantyRepo({ startYmd: addDaysYmd(todayVn, -20), endYmd });
  const customerRequestsService = createCustomerRequestsService({
    repository: () => repo,
    transaction: noTx,
    notifier: noopNotifier,
    dispatch: noopDispatch,
  });
  const { server, call } = await start({ customerRequestsService });
  try {
    const elig = await call('GET', '/customer/requests/1/warranty-eligibility');
    assert.ok(elig.body.data.available_dates.includes(endYmd));
    const late = await call('POST', '/customer/requests/1/warranty', { scheduled_date: endYmd, time_slot: '18h00 - 20h00' });
    assert.equal(late.status, 400);
    assert.equal(late.body.code, 'INVALID_TIME_SLOT');
    const dayBefore = await call('POST', '/customer/requests/1/warranty', {
      scheduled_date: addDaysYmd(endYmd, -1), time_slot: '18h00 - 20h00',
    });
    assert.equal(dayBefore.status, 201, 'ngày trước hạn vẫn nhận ca 18h00');
    const ok = await call('POST', '/customer/requests/1/warranty', { scheduled_date: endYmd, time_slot: '16h00 - 18h00' });
    assert.equal(ok.status, 201);
  } finally {
    server.close();
  }
});

test('TC-04..TC-07: HTTP GET warranty-eligibility & POST warranty validation + booking', async () => {
  const todayVn = toVnClock(new Date()).ymd;
  const startYmd = addDaysYmd(todayVn, -5);
  const endYmd = addDaysYmd(todayVn, 10);
  const tomorrowVn = addDaysYmd(todayVn, 1);
  const tooFarVn = addDaysYmd(todayVn, 8);

  const repo = makeWarrantyRepo({ startYmd, endYmd });
  const customerRequestsService = createCustomerRequestsService({
    repository: () => repo,
    transaction: noTx,
    notifier: noopNotifier,
    dispatch: noopDispatch,
  });
  const { server, call } = await start({ customerRequestsService });

  try {
    // GET eligibility
    const eligRes = await call('GET', '/customer/requests/1/warranty-eligibility');
    assert.equal(eligRes.status, 200);
    assert.equal(eligRes.body.data.eligible, true);
    assert.equal(eligRes.body.data.warranty_end_date, endYmd);
    assert.ok(eligRes.body.data.available_dates.includes(tomorrowVn));

    // Partial schedule (missing time_slot) -> 400
    const partialRes = await call('POST', '/customer/requests/1/warranty', { scheduled_date: tomorrowVn });
    assert.equal(partialRes.status, 400);

    // Date out of range (> today + 7) -> 400 DATE_OUT_OF_RANGE
    const outOfRangeRes = await call('POST', '/customer/requests/1/warranty', {
      scheduled_date: tooFarVn,
      time_slot: '08h00 - 10h00',
    });
    assert.equal(outOfRangeRes.status, 400);
    assert.equal(outOfRangeRes.body.code, 'DATE_OUT_OF_RANGE');

    // Invalid time slot -> 400
    const badSlotRes = await call('POST', '/customer/requests/1/warranty', {
      scheduled_date: tomorrowVn,
      time_slot: '22:00-23:00',
    });
    assert.equal(badSlotRes.status, 400);

    // Valid scheduled booking with issue_description & contact overrides
    const okRes = await call('POST', '/customer/requests/1/warranty', {
      scheduled_date: tomorrowVn,
      time_slot: '08h00 - 10h00',
      issue_description: 'Máy lạnh vẫn kêu to sau khi sửa <script>alert(1)</script>',
      contact_phone: '0988777666',
      contact_address: '99 Lê Lợi, Hà Nội',
    });
    assert.equal(okRes.status, 201);
    assert.equal(okRes.body.data.request.request_status, 'WARRANTY_PENDING');
    assert.equal(okRes.body.data.request.request_type, 'WARRANTY');
    assert.equal(Number(okRes.body.data.request.items[0].selected_price), 0);
    assert.equal(okRes.body.data.request.address.contact_phone, '0988777666');
    assert.equal(okRes.body.data.request.address.address_text, '99 Lê Lợi, Hà Nội');
    assert.ok(!okRes.body.data.request.problem_description.includes('<script>'));
    const { scheduled_start } = parseSlotRangeUtc(tomorrowVn, '08h00 - 10h00');
    assert.equal(new Date(okRes.body.data.request.preferred_time).toISOString(), scheduled_start.toISOString());
  } finally {
    server.close();
  }
});

test('TC-08: scheduler.jobs.notifyExpiringWarranties skips before 08:30 VN and notifies D-7, D-3, D-1 after 08:30 VN', async () => {
  const sent = [];
  const fakeNotifier = () => ({
    async users(userIds, payload, requestId) {
      sent.push({ userIds, payload, requestId });
    },
  });

  const fakeRepo = {
    async expiringWarranties({ daysList }) {
      assert.deepEqual(daysList, [7, 3, 1]);
      return [
        { request_id: '101', request_code: 'REQ-101', customer_user_id: '11', warranty_end_date: '2026-11-25', days_left: 7 },
        { request_id: '102', request_code: 'REQ-102', customer_user_id: '12', warranty_end_date: '2026-11-21', days_left: 3 },
        { request_id: '103', request_code: 'REQ-103', customer_user_id: '13', warranty_end_date: '2026-11-19', days_left: 1 },
      ];
    },
  };

  const scheduler = createSchedulerService({
    transaction: async (w) => w({}),
    repository: () => fakeRepo,
    notifier: fakeNotifier,
  });

  // 08:00 VN (01:00 UTC) -> skipped
  const early = await scheduler.jobs.notifyExpiringWarranties(new Date('2026-11-18T01:00:00Z'));
  assert.equal(early, 0);
  assert.equal(sent.length, 0);

  // 09:00 VN (02:00 UTC) -> sends 3 notifications
  const ran = await scheduler.jobs.notifyExpiringWarranties(new Date('2026-11-18T02:00:00Z'));
  assert.equal(ran, 3);
  assert.equal(sent.length, 3);
  assert.equal(sent[0].payload.type, 'WARRANTY_EXPIRING_SOON');
  assert.ok(sent[0].payload.title.includes('7 ngày'));
  assert.ok(sent[1].payload.title.includes('3 ngày'));
  assert.ok(sent[2].payload.title.includes('1 ngày'));
});

test('Nhắc hạn bảo hành: đơn có giai đoạn 2 không ghi "bảo hành miễn phí", nói rõ linh kiện tính phí; đơn chỉ có giai đoạn 1 giữ nội dung cũ', async () => {
  const sent = [];
  const scheduler = createSchedulerService({
    transaction: async (w) => w({}),
    repository: () => ({
      async expiringWarranties() {
        return [7, 3, 1].map((d) => ({ request_id: `20${d}`, request_code: `REQ-20${d}`, customer_user_id: '21',
          warranty_end_date: '2026-11-25', days_left: d, membership_support: true }))
          .concat({ request_id: '301', request_code: 'REQ-301', customer_user_id: '31', warranty_end_date: '2026-11-21', days_left: 3, membership_support: false });
      },
    }),
    notifier: () => ({ async users(userIds, payload) { sent.push(payload); } }),
  });

  assert.equal(await scheduler.jobs.notifyExpiringWarranties(new Date('2026-11-18T02:00:00Z')), 4);
  for (const payload of sent.slice(0, 3)) {
    assert.equal(payload.type, 'WARRANTY_EXPIRING_SOON');
    assert.ok(!`${payload.title} ${payload.body}`.includes('bảo hành miễn phí'), payload.body);
    assert.ok(payload.body.includes('linh kiện tính phí'), payload.body);
  }
  assert.ok(sent[0].title.includes('7 ngày'));
  assert.ok(sent[1].title.includes('3 ngày'));
  assert.ok(sent[2].title.includes('1 ngày'));
  assert.ok(sent[3].body.includes('bảo hành miễn phí'));
});

test('Bảo hành: danh sách ngày gợi ý bỏ Chủ nhật / ngày lễ (POST /warranty chặn các ngày này); hôm nay nghỉ -> không có ca hôm nay', async () => {
  const ymd = (n) => addDaysYmd(toVnClock(new Date()).ymd, n);
  const original = { request_id: '50', request_code: 'REQ-50', customer_id: '5', request_type: 'STANDARD', request_status: 'COMPLETED',
    warranty_days: 30, warranty_start_date: ymd(-1), warranty_end_date: ymd(2), membership_support_days: 30,
    membership_support_end_date: ymd(29), membership_tier_code: 'member', items: [] };
  const repo = {
    async findOrCreateCustomer() { return { customer_id: '5' }; },
    async findRequestById(id, { customerId } = {}) { return String(id) === '50' && customerId === '5' ? original : null; },
    async findOpenWarrantyOf() { return null; },
  };
  const eligibility = async (closed) => createCustomerRequestsService({
    repository: () => repo, notifier: noopNotifier, dispatch: noopDispatch,
    workingDays: () => ({ async closedDays() { return new Set(closed); } }),
  }).getWarrantyEligibility('57', '50');

  const open = await eligibility([]);
  assert.ok(open.available_dates.includes(ymd(1)) && open.available_dates.includes(ymd(2)));
  const closed = await eligibility([ymd(0), ymd(1)]);
  assert.deepEqual(closed.available_dates, open.available_dates.filter((d) => d !== ymd(0) && d !== ymd(1)));
  assert.deepEqual(closed.available_slots_today, [], 'hôm nay là ngày nghỉ -> không có ca hôm nay');
});
