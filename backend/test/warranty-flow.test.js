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
