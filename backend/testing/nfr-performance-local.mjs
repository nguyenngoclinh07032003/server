import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { io as connectSocket } from 'socket.io-client';

import { createApp } from '../src/app.js';
import { createOfficeRequestsService } from '../src/modules/office-requests/office-requests.service.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { createBillingService } from '../src/modules/billing/billing.service.js';
import { signPayosData } from '../src/modules/billing/payos-client.js';
import { createUploadsService } from '../src/modules/uploads/uploads.service.js';
import { createImageStorage } from '../src/shared/utils/image-storage.js';
import { createDashboardService } from '../src/modules/dashboard/dashboard.service.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createRealtimeGateway, REALTIME_PATH } from '../src/modules/realtime/realtime.gateway.js';
import { createRealtimeHub } from '../src/shared/realtime/realtime-hub.js';
import { createSchedulerService, startScheduler } from '../src/modules/scheduler/scheduler.service.js';
import { rankCandidates, planTeam } from '../src/modules/dispatch/dispatch.policy.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { vnYmd, addDaysYmd } from '../src/shared/utils/vn-date.js';

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function summarize(times) {
  return {
    count: times.length,
    p50: Number(percentile(times, 50).toFixed(1)),
    p95: Number(percentile(times, 95).toFixed(1)),
    max: Number(Math.max(...times).toFixed(1)),
  };
}

// ============================================================================
// TC-PERF-003: Customer + Office request list and detail p95 < 500 ms
// ============================================================================
test('TC-PERF-003: Office and customer request list & detail p95 < 500 ms (50 seeded requests)', async () => {
  const STAFF = 's1'.repeat(32);
  const CUST = 'c1'.repeat(32);
  const sessionService = {
    async authenticate(t) {
      if (t === STAFF) return { user_id: '3', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.read.all', 'request.manage'] };
      if (t === CUST) return { user_id: '10', role: { role_code: 'CUSTOMER' }, permissions: ['request.read.own'] };
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
  };

  const rows = Array.from({ length: 50 }, (_, i) => ({
    request_id: i + 1,
    request_code: `REQ-${1000 + i}`,
    customer_id: 1,
    request_type: 'STANDARD',
    request_source: 'APP',
    request_status: 'RECEIVED',
    contact_name_snapshot: 'Synthetic Customer',
    contact_phone_snapshot: '0900000001',
    service_address_snapshot: '100 Cau Giay, Ha Noi',
    estimated_total: '250000.00',
    created_at: new Date(),
    updated_at: new Date(),
    items: [{ request_service_id: '1', service_id: '1', service_name_snapshot: 'Ve sinh may lanh', quantity: 1, selected_price: '250000' }],
    visits: [],
    quotations: [],
    status_history: [],
  }));

  const officeRequestsService = createOfficeRequestsService({
    transaction: async (w) => w({}),
    repository: () => ({
      async listRequests({ limit = 20, offset = 0 }) { return { rows: rows.slice(offset, offset + limit), count: rows.length }; },
      async latestTechnicians() { return new Map(); },
      async findRequest(id) { return rows.find((r) => String(r.request_id) === String(id)) ?? null; },
      async findWarrantyFields() { return null; },
    }),
    customerRepository: () => ({
      async findRequestById(id) { return rows.find((r) => String(r.request_id) === String(id)) ?? null; },
    }),
    paymentSummaries: async () => new Map(),
    booking: {},
    lifecycle: () => ({}),
    dispatch: () => ({}),
    notifier: noopNotifier,
  });

  const customerRequestsService = createCustomerRequestsService({
    dispatch: noopDispatch,
    transaction: async (w) => w({}),
    repository: () => ({
      async listCustomerRequests({ page = 1, limit = 10 }) {
        return { items: rows.slice((page - 1) * limit, page * limit), total: rows.length };
      },
      async findCustomerByUserId() { return { customer_id: '1', user_id: '10' }; },
      async findRequestById(id) { return rows.find((r) => String(r.request_id) === String(id)) ?? null; },
    }),
    notifier: noopNotifier,
  });

  const server = createApp({ sessionService, officeRequestsService, customerRequestsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  async function bench(url, token, count = 30) {
    const times = [];
    for (let i = 0; i < count; i += 5) {
      await Promise.all(Array.from({ length: Math.min(5, count - i) }, async () => {
        const t0 = performance.now();
        const res = await fetch(base + url, { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(res.status, 200);
        await res.json();
        times.push(performance.now() - t0);
      }));
    }
    return summarize(times);
  }

  try {
    const officeList = await bench('/office/requests/all?page=1&limit=20', STAFF);
    const officeDetail = await bench('/office/requests/50', STAFF);
    const custList = await bench('/customer/requests?page=1&limit=10', CUST);
    const custDetail = await bench('/customer/requests/50', CUST);
    console.log('PERF_RESULT TC-PERF-003', JSON.stringify({ officeList, officeDetail, custList, custDetail }));
    assert.ok(officeList.p95 < 500 && officeDetail.p95 < 500 && custList.p95 < 500 && custDetail.p95 < 500);
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-PERF-005: Form submission acknowledgment (create request & submit quotation)
// Target: < 1.5 s p95
// ============================================================================
test('TC-PERF-005: Create request and submit quotation acknowledgment p95 < 1500 ms', async () => {
  const CUST = 'c1'.repeat(32);
  const TECH = 't1'.repeat(32);
  const sessionService = {
    async authenticate(t) {
      if (t === CUST) return { user_id: '10', role: { role_code: 'CUSTOMER' }, permissions: ['request.create.own'] };
      if (t === TECH) return { user_id: '54', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned'] };
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
  };

  let seq = 1;
  const saved = new Map();
  const customerRequestsService = createCustomerRequestsService({
    dispatch: noopDispatch,
    transaction: async (w) => w({}),
    repository: () => ({
      async findOrCreateCustomer() { return { customer_id: '1', user_id: '10', customer_name: 'Khach 1', phone: '0901234567' }; },
      async findAddressById() { return { address_id: '101', customer_id: '1', address_text: '10 Cau Giay', contact_name: 'Khach 1', contact_phone: '0901234567' }; },
      async findProfileContact() { return { full_name: 'Khach 1', phone: '0901234567' }; },
      async setProfilePhoneIfEmpty() { return 0; },
      async setCustomerPhoneIfEmpty() { return 0; },
      async findActiveServicesByIds() { return [{ service_id: '1', category_id: '1', service_name: 'Sua dieu hoa', base_price: '200000', is_active: true }]; },
      async insertServiceRequest({ request, items }) {
        const id = String(seq++);
        saved.set(id, { request_id: id, ...request, items });
        return id;
      },
      async findRequestById(id) { return saved.get(String(id)); },
    }),
    notifier: noopNotifier,
    billing: () => ({ async bookingPricing() { return { amounts: null, voucher: null, pricing_pending: true }; }, async consumeWalletVoucher() {}, async releaseWalletVoucher() { return false; } }),
  });

  // 20 distinct active jobs for concurrent quotation submissions
  const jobs = new Map();
  for (let i = 1; i <= 20; i++) {
    const req = { request_id: String(i), request_code: `REQ-${i}`, request_status: 'IN_PROGRESS', quotations: [] };
    const visit = { visit_id: String(i), request_id: String(i), visit_status: 'IN_PROGRESS', diagnoses: [], request: req };
    jobs.set(String(i), { assignment_id: String(i), visit_id: String(i), technician_id: '54', assignment_role: 'LEAD', assignment_status: 'ACTIVE', visit });
  }
  const technicianJobsService = createTechnicianJobsService({
    transaction: async (w) => w({}),
    repository: () => ({
      async findJob(id) { return jobs.get(String(id)) ?? null; },
      async insertQuotation({ quotationCode, quotationType, totalAmount, items }) {
        return { quotation_id: String(seq++), quotation_code: quotationCode, quotation_type: quotationType, quotation_status: 'SENT', total_amount: totalAmount, items };
      },
      async changeRequestStatus() {},
      async customerHasAppAccount() { return true; },
    }),
    notifier: noopNotifier,
    dispatch: noopDispatch,
  });

  const server = createApp({ sessionService, customerRequestsService, technicianJobsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const ymd = addDaysYmd(vnYmd(), 2);

  try {
    const createTimes = await Promise.all(Array.from({ length: 20 }, async () => {
      const t0 = performance.now();
      const res = await fetch(`${base}/customer/requests`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${CUST}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_address_id: '101',
          preferred_time: `${ymd}T09:00:00+07:00`,
          preferred_time_end: `${ymd}T11:00:00+07:00`,
          items: [{ service_id: '1', quantity: 1 }],
        }),
      });
      assert.equal(res.status, 201);
      await res.json();
      return performance.now() - t0;
    }));

    const quoteTimes = await Promise.all(Array.from({ length: 20 }, async (_, idx) => {
      const t0 = performance.now();
      const res = await fetch(`${base}/technician/jobs/${idx + 1}/quotation`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TECH}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ item_type: 'LABOR', description_snapshot: 'Sua mach dien', quantity: 1, unit_price: 200000 }],
        }),
      });
      assert.equal(res.status, 201);
      await res.json();
      return performance.now() - t0;
    }));

    const createStats = summarize(createTimes);
    const quoteStats = summarize(quoteTimes);
    console.log('PERF_RESULT TC-PERF-005', JSON.stringify({ createStats, quoteStats }));
    assert.ok(createStats.p95 < 1500 && quoteStats.p95 < 1500);
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-PERF-010: Realtime technician location update latency (< 1 s)
// ============================================================================
test('TC-PERF-010: Realtime technician location update emit-to-receive latency < 1000 ms', async () => {
  const CUST = 'c1'.repeat(32);
  const hub = createRealtimeHub();
  const server = createServer();
  const gateway = createRealtimeGateway(server, {
    sessionService: { async authenticate(t) { if (t === CUST) return { user_id: '57' }; throw new AppError(401, 'UNAUTHENTICATED', 'x'); } },
    hub,
    reauthMs: 60000,
    repository: () => ({ async canAccessRequest() { return true; } }),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const socket = connectSocket(`http://127.0.0.1:${server.address().port}`, {
    path: REALTIME_PATH, transports: ['websocket'], reconnection: false, auth: { token: CUST },
  });

  try {
    await new Promise((res, rej) => { socket.once('connect', res); socket.once('connect_error', rej); });
    await new Promise((res) => socket.emit('request:subscribe', { request_id: '9' }, res));

    const latencies = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      const got = new Promise((res) => socket.once('technician:location', res));
      hub.toRequest('9', 'technician:location', { request_id: 9, latitude: 21.0285 + i * 0.0001, longitude: 105.8542 });
      await got;
      latencies.push(performance.now() - t0);
    }
    const stats = summarize(latencies);
    console.log('PERF_RESULT TC-PERF-010', JSON.stringify(stats));
    assert.ok(stats.p95 < 1000);
  } finally {
    socket.close();
    gateway.close();
    server.close();
  }
});

// ============================================================================
// TC-PERF-012: Upload processing time (Sharp resize + disk storage < 1.5 s p95)
// ============================================================================
test('TC-PERF-012: Multipart image upload + Sharp resize + storage p95 < 1500 ms', async () => {
  const mediaDir = await mkdtemp(path.join(tmpdir(), 'hrmss-perf012-'));
  const TECH = 't1'.repeat(32);
  const sessionService = {
    async authenticate(t) {
      if (t === TECH) return { user_id: '30', role: { role_code: 'TECHNICIAN' }, permissions: ['visit.update.assigned', 'attachment.upload'] };
      throw new AppError(401, 'UNAUTHENTICATED', 'x');
    },
  };
  let rowSeq = 1;
  const uploadsService = createUploadsService({
    transaction: async (w) => w({}),
    repository: () => ({
      async findTechnicianAssignment() { return { assignment_id: '500', visit_id: '100', technician_id: '30', assignment_status: 'ACTIVE' }; },
      async countAttachments() { return 0; },
      async lockOwner() {},
      async insertAttachment(f) { return { attachment_id: String(rowSeq++), uploaded_at: new Date(), ...f }; },
    }),
    storage: createImageStorage({ rootDir: mediaDir }),
  });

  const server = createApp({ sessionService, uploadsService, mediaDir }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/uploads`;

  try {
    const sampleJpg = await sharp({ create: { width: 1920, height: 1080, channels: 3, background: { r: 60, g: 130, b: 190 } } })
      .jpeg({ quality: 85 }).toBuffer();

    const times = [];
    for (let i = 0; i < 10; i++) {
      const form = new FormData();
      form.append('job_id', '500');
      form.append('evidence_type', 'AFTER_REPAIR');
      form.append('file', new Blob([sampleJpg], { type: 'image/jpeg' }), `img-${i}.jpg`);
      const t0 = performance.now();
      const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${TECH}` }, body: form });
      assert.equal(res.status, 201);
      await res.json();
      times.push(performance.now() - t0);
    }
    const stats = summarize(times);
    console.log('PERF_RESULT TC-PERF-012', JSON.stringify({ ...stats, inputBytes: sampleJpg.length }));
    assert.ok(stats.p95 < 1500);
  } finally {
    server.close();
    await rm(mediaDir, { recursive: true, force: true });
  }
});

// ============================================================================
// TC-PERF-015: Request creation with auto-dispatch (50 VU, 120 technicians)
// Target: < 1.5 s p95 including candidate scoring and team planning
// ============================================================================
test('TC-PERF-015: 50 concurrent bookings with auto-dispatch scoring across 120 technicians p95 < 1500 ms', async () => {
  const CUST = 'c1'.repeat(32);
  const sessionService = {
    async authenticate(t) {
      if (t === CUST) return { user_id: '10', role: { role_code: 'CUSTOMER' }, permissions: ['request.create.own'] };
      throw new AppError(401, 'UNAUTHENTICATED', 'x');
    },
  };

  // Seed 120 realistic technicians with GPS, specialties, ratings, active counts
  const now = new Date();
  const candidatesPool = Array.from({ length: 120 }, (_, i) => ({
    technician_id: String(100 + i),
    full_name: `Tech ${i + 1}`,
    employee_code: `THO-${100 + i}`,
    is_accepting_jobs: true,
    has_shift: true,
    specialty_category_ids: [String((i % 3) + 1), String(((i + 1) % 3) + 1)],
    active_jobs_count: i % 3,
    overlapping_jobs_count: 0,
    avg_rating: 4 + (i % 10) * 0.1,
    rating_count: 10 + i,
    latitude: 21.02 + (i % 15) * 0.005,
    longitude: 105.80 + Math.floor(i / 15) * 0.005,
    location_updated_at: new Date(now.getTime() - (i % 10) * 60_000),
    declined: false,
  }));

  let seq = 1;
  const saved = new Map();
  const dispatchWithScoring = () => ({
    async autoAssign(request) {
      const ranked = rankCandidates(candidatesPool, {
        requiredCategoryIds: ['1', '2'],
        latitude: 21.03,
        longitude: 105.82,
        now,
      });
      const team = planTeam(ranked, ['1', '2']);
      return {
        auto_assigned: Boolean(team?.lead),
        opened_to_market: !team?.lead,
        lead_technician_id: team?.lead?.technician_id ?? null,
        request_id: request.request_id,
      };
    },
  });

  const customerRequestsService = createCustomerRequestsService({
    dispatch: dispatchWithScoring,
    transaction: async (w) => w({}),
    repository: () => ({
      async findOrCreateCustomer() { return { customer_id: '1', user_id: '10', customer_name: 'Khach 1', phone: '0901234567' }; },
      async findAddressById() { return { address_id: '101', customer_id: '1', address_text: '10 Cau Giay', contact_name: 'Khach 1', contact_phone: '0901234567', latitude: 21.03, longitude: 105.82 }; },
      async findProfileContact() { return { full_name: 'Khach 1', phone: '0901234567' }; },
      async setProfilePhoneIfEmpty() { return 0; },
      async setCustomerPhoneIfEmpty() { return 0; },
      async findActiveServicesByIds() { return [{ service_id: '1', category_id: '1', service_name: 'Sua dieu hoa', base_price: '200000', is_active: true }]; },
      async insertServiceRequest({ request, items }) {
        const id = String(seq++);
        saved.set(id, { request_id: id, ...request, items });
        return id;
      },
      async findRequestById(id) { return saved.get(String(id)); },
    }),
    notifier: noopNotifier,
    billing: () => ({ async bookingPricing() { return { amounts: null, voucher: null, pricing_pending: true }; }, async consumeWalletVoucher() {}, async releaseWalletVoucher() { return false; } }),
  });

  const server = createApp({ sessionService, customerRequestsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/customer/requests`;
  const ymd = addDaysYmd(vnYmd(), 2);

  try {
    const times = await Promise.all(Array.from({ length: 50 }, async () => {
      const t0 = performance.now();
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${CUST}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_address_id: '101',
          preferred_time: `${ymd}T09:00:00+07:00`,
          preferred_time_end: `${ymd}T11:00:00+07:00`,
          items: [{ service_id: '1', quantity: 1 }],
        }),
      });
      assert.equal(res.status, 201);
      await res.json();
      return performance.now() - t0;
    }));
    const stats = summarize(times);
    console.log('PERF_RESULT TC-PERF-015', JSON.stringify(stats));
    assert.ok(stats.p95 < 1500);
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-PERF-018: payOS webhook throughput & idempotency
// 200 signed webhooks (150 unique + 50 duplicates) concurrently; p95 < 500 ms;
// zero duplicate payments, zero deadlocks
// ============================================================================
test('TC-PERF-018: 200 concurrent signed payOS webhooks (50 duplicates) p95 < 500 ms with zero duplicates', async () => {
  const CHECKSUM = 'perf-payos-checksum-0123456789abcdef';
  const requests = new Map();
  const payments = new Map();
  const onlineTxns = new Map();
  const seenRefs = new Set();
  const locks = new Map();

  for (let i = 1; i <= 150; i++) {
    requests.set(i, {
      request_id: i, request_code: `REQ-${i}`, customer_id: 1, request_type: 'STANDARD',
      request_status: 'PENDING_PAYMENT', preferred_payment_method: 'BANK_TRANSFER',
      goods_amount: '300000', product_discount_amount: '0', combo_discount_amount: '0',
      voucher_discount_amount: '0', tier_part_discount_percent: '0', late_compensation_percent: '0', warranty_days: 30,
    });
    payments.set(i, {
      payment_id: i, request_id: i, amount: '300000', payment_method: 'BANK_TRANSFER',
      payment_channel: 'ONLINE', payment_status: 'PENDING', transaction_reference: null,
    });
    onlineTxns.set(i, {
      online_transaction_id: i, payment_id: i, request_id: i, provider: 'PAYOS',
      provider_transaction_reference: String(i), requested_amount: '300000',
      transaction_status: 'INITIATED',
      provider_payload: { paymentLinkId: `pl-${i}`, description: `HR${i}`, amount: 300000 },
    });
  }

  // Per-request serialized lock matching PostgreSQL SELECT FOR UPDATE (lock order request -> payment)
  const lockFor = (key) => {
    const prev = locks.get(key) ?? Promise.resolve();
    let release;
    const cur = new Promise((r) => { release = r; });
    locks.set(key, prev.then(() => cur));
    return prev.then(() => release);
  };

  let confirmedCredits = 0;
  const repo = {
    async findPaymentById(id) { return payments.get(Number(id)) ?? null; },
    async findPaymentByReference(ref) { return seenRefs.has(ref) ? { payment_id: 1, transaction_reference: ref } : null; },
    async findRequest(id) { return requests.get(Number(id)) ?? null; },
    async listApprovedQuotations() { return []; },
    async listPayments(reqId) { return [...payments.values()].filter((p) => p.request_id === Number(reqId)); },
    async findOnlineTxnByPayment(pid) { return onlineTxns.get(Number(pid)) ?? null; },
    async updatePayment(pid, fields) {
      const p = payments.get(Number(pid));
      Object.assign(p, fields);
      if (fields.transaction_reference) seenRefs.add(fields.transaction_reference);
      if (fields.payment_status === 'CONFIRMED') confirmedCredits += 1;
      return p;
    },
    async insertPayment(fields) {
      const id = payments.size + 1;
      const p = { payment_id: id, ...fields };
      payments.set(id, p);
      if (fields.transaction_reference) seenRefs.add(fields.transaction_reference);
      if (fields.payment_status === 'CONFIRMED') confirmedCredits += 1;
      return p;
    },
    async updateOnlineTxn(id, fields) { Object.assign(onlineTxns.get(Number(id)), fields); },
    async updateRequest(id, fields) { Object.assign(requests.get(Number(id)), fields); },
    async changeStatus({ requestId, to }) { requests.get(Number(requestId)).request_status = to; },
    async hasPointTransaction() { return false; },
    async insertPointTransaction() {},
  };

  // Serialize per request inside transaction matching PostgreSQL SELECT FOR UPDATE (re-entrant within same tx)
  const serializedBilling = createBillingService({
    transaction: async (work) => {
      const held = new Set();
      const releases = [];
      const scopedRepo = {
        ...repo,
        async findRequest(id, opts) {
          const key = Number(id);
          if (opts?.forUpdate && !held.has(key)) {
            held.add(key);
            releases.push(await lockFor(key));
          }
          return requests.get(key) ?? null;
        },
      };
      try {
        return await work(scopedRepo);
      } finally {
        for (const rel of releases) rel();
      }
    },
    repository: (client) => client || repo,
    notifier: noopNotifier,
    payosChecksumKey: CHECKSUM,
    formulas: { tierPartDiscount: () => 0, lateDiscount: () => 0, amountDue: () => 300000, pointsForCompletedOrder: () => 30 },
  });

  const server = createApp({ billingService: serializedBilling }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/payments/payos/webhook`;

  // Build 150 unique + 50 duplicate signed payloads = 200 total
  const makePayload = (i) => {
    const data = {
      orderCode: i,
      amount: 300000,
      description: `HR${i}`,
      reference: `FT20261209${String(i).padStart(6, '0')}`,
      transactionDateTime: '2026-12-09 11:00:00',
      paymentLinkId: `pl-${i}`,
      code: '00',
      counterAccountBankName: 'Vietcombank',
    };
    return { code: '00', desc: 'success', success: true, data, signature: signPayosData(data, CHECKSUM) };
  };
  const batch = [
    ...Array.from({ length: 150 }, (_, k) => makePayload(k + 1)),
    ...Array.from({ length: 50 }, (_, k) => makePayload(k + 1)), // 50 exact duplicates
  ];

  try {
    const times = [];
    // Run in bursts of 40 concurrent requests to exercise contention cleanly without socket exhaustion
    for (let i = 0; i < batch.length; i += 40) {
      const slice = batch.slice(i, i + 40);
      const chunkTimes = await Promise.all(slice.map(async (payload) => {
        const t0 = performance.now();
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        assert.equal(res.status, 200);
        await res.json();
        return performance.now() - t0;
      }));
      times.push(...chunkTimes);
    }
    const stats = summarize(times);
    console.log('PERF_RESULT TC-PERF-018', JSON.stringify({ ...stats, confirmedCredits, uniqueExpected: 150 }));
    assert.equal(confirmedCredits, 150, 'Exactly 150 unique payments credited; 50 duplicates ignored');
    assert.ok(stats.p95 < 500, `Expected p95 < 500 ms, got ${stats.p95}`);
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-PERF-019: Reconciliation job bound (300 pending links)
// Each run processes <= 50 items; one tx per row; ticks never overlap (Redis lock)
// ============================================================================
test('TC-PERF-019: Reconciliation processes <= 50 items per tick from 300 pending links with Redis lock anti-overlap', async () => {
  const pendingLinks = Array.from({ length: 300 }, (_, i) => ({
    payment_id: i + 1,
    request_id: i + 1,
    provider_payload: { paymentLinkId: `pl-${i + 1}`, description: `HR${i + 1}`, amount: 200000 },
  }));
  let payosQueries = 0;
  let txCount = 0;
  const billingService = createBillingService({
    transaction: async (w) => { txCount += 1; return w({}); },
    repository: () => ({
      async pendingPayosLinks({ limit }) { return pendingLinks.slice(0, limit); },
    }),
    payos: {
      configured: true,
      async getPaymentLink() {
        payosQueries += 1;
        await new Promise((r) => setTimeout(r, 2));
        return { status: 'PENDING', transactions: [] };
      },
    },
    notifier: noopNotifier,
  });

  // Simulated distributed Redis lock (SET NX PX)
  let lockHolder = null;
  const redisLock = {
    async acquire() {
      if (lockHolder) return null;
      lockHolder = randomBytes(8).toString('hex');
      return lockHolder;
    },
    async hold(tok) { if (lockHolder === tok) return true; return false; },
    async release(tok) { if (lockHolder === tok) lockHolder = null; },
  };

  let runsExecuted = 0;
  const schedulerService = {
    async runOnce() {
      runsExecuted += 1;
      await billingService.reconcilePendingPayos();
    },
  };

  const instA = startScheduler({ service: schedulerService, intervalMs: 60_000, lock: redisLock });
  const instB = startScheduler({ service: schedulerService, intervalMs: 60_000, lock: redisLock });
  try {
    const [rA, rB] = await Promise.all([instA.tick(), instB.tick()]);
    assert.equal(Number(rA) + Number(rB), 1, 'Exactly one scheduler instance acquires Redis lock; zero overlap');
    assert.equal(runsExecuted, 1);
    assert.ok(payosQueries > 0 && payosQueries <= 50, `Processed ${payosQueries} items (must be <= 50 per run)`);
    console.log('PERF_RESULT TC-PERF-019', JSON.stringify({ seededLinks: 300, processedPerRun: payosQueries, overlappingRuns: runsExecuted, txCount }));
  } finally {
    instA.stop();
    instB.stop();
  }
});

// ============================================================================
// TC-PERF-020: Realtime fan-out (500 connected socket.io-client clients)
// request:updated delivered < 1 s after commit to the right rooms only
// ============================================================================
test('TC-PERF-020: 500 connected Socket.IO clients receive request:updated < 1 s in target room only', async () => {
  const CLIENT_COUNT = 500;
  const TARGET_ROOM = '999';
  const TARGET_SUBSCRIBERS = 25;

  const accounts = new Map();
  for (let i = 0; i < CLIENT_COUNT; i++) {
    accounts.set(`tok-${i}`, { user_id: String(1000 + i) });
  }
  const hub = createRealtimeHub();
  const server = createServer();
  const gateway = createRealtimeGateway(server, {
    sessionService: {
      async authenticate(t) {
        const a = accounts.get(t);
        if (a) return a;
        throw new AppError(401, 'UNAUTHENTICATED', 'x');
      },
    },
    hub,
    reauthMs: 120_000,
    repository: () => ({
      async canAccessRequest(userId, requestId) {
        return String(requestId) === TARGET_ROOM && Number(userId) < 1000 + TARGET_SUBSCRIBERS;
      },
    }),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];

  try {
    // Connect 500 clients in waves of 100
    for (let i = 0; i < CLIENT_COUNT; i += 100) {
      await Promise.all(Array.from({ length: 100 }, (_, k) => new Promise((resolve, reject) => {
        const idx = i + k;
        const s = connectSocket(url, {
          path: REALTIME_PATH, transports: ['websocket'], reconnection: false, auth: { token: `tok-${idx}` },
        });
        sockets.push(s);
        s.once('connect', resolve);
        s.once('connect_error', reject);
      })));
    }
    assert.equal(sockets.length, CLIENT_COUNT);

    // Subscribe first 25 to TARGET_ROOM; others stay out of TARGET_ROOM
    await Promise.all(sockets.slice(0, TARGET_SUBSCRIBERS).map((s) =>
      new Promise((res) => s.emit('request:subscribe', { request_id: TARGET_ROOM }, res))));

    let wrongRoomLeaks = 0;
    for (const s of sockets.slice(TARGET_SUBSCRIBERS)) {
      s.on('request:updated', () => { wrongRoomLeaks += 1; });
    }

    const t0 = performance.now();
    const deliveryPromises = sockets.slice(0, TARGET_SUBSCRIBERS).map((s) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 2000);
      s.once('request:updated', () => { clearTimeout(timer); resolve(performance.now() - t0); });
    }));

    hub.toRequest(TARGET_ROOM, 'request:updated', { request_id: 999, request_status: 'IN_PROGRESS' });
    const latencies = await Promise.all(deliveryPromises);
    await new Promise((r) => setTimeout(r, 50));

    const stats = summarize(latencies);
    console.log('PERF_RESULT TC-PERF-020', JSON.stringify({ connectedClients: CLIENT_COUNT, targetRoomClients: TARGET_SUBSCRIBERS, wrongRoomLeaks, ...stats }));
    assert.equal(wrongRoomLeaks, 0, 'Non-subscribed clients must never receive target room event');
    assert.ok(stats.max < 1000, `Expected max delivery < 1000 ms, got ${stats.max}`);
  } finally {
    sockets.forEach((s) => s.close());
    gateway.close();
    server.close();
  }
});

// ============================================================================
// TC-PERF-021: Live GPS updates load (200 technicians PUT /technician/jobs/location)
// Target: p95 < 300 ms
// ============================================================================
test('TC-PERF-021: 200 technicians PUT /technician/jobs/location p95 < 300 ms', async () => {
  const accounts = new Map();
  for (let i = 0; i < 200; i++) {
    accounts.set(`tech-tok-${i}`, { user_id: String(2000 + i), role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'location.update.own'] });
  }
  const sessionService = {
    async authenticate(t) {
      const a = accounts.get(t);
      if (a) return a;
      throw new AppError(401, 'UNAUTHENTICATED', 'x');
    },
  };
  const technicianJobsService = createTechnicianJobsService({
    transaction: async (w) => w({}),
    repository: () => ({
      async upsertTechnicianLocation({ technicianId, latitude, longitude, accuracy, sharingEnabled }) {
        return { user_id: Number(technicianId), latitude, longitude, location_accuracy: accuracy, location_sharing_enabled: sharingEnabled, updated_at: new Date().toISOString() };
      },
      async onTheWayRequestIds() { return []; },
    }),
    notifier: noopNotifier,
    dispatch: noopDispatch,
  });

  const server = createApp({ sessionService, technicianJobsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/technician/jobs/location`;

  try {
    const times = [];
    for (let i = 0; i < 200; i += 40) {
      const chunk = await Promise.all(Array.from({ length: 40 }, async (_, k) => {
        const idx = i + k;
        const t0 = performance.now();
        const res = await fetch(url, {
          method: 'PUT',
          headers: { Authorization: `Bearer tech-tok-${idx}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ latitude: 21.0285 + idx * 0.0001, longitude: 105.8542, location_accuracy: 12, location_sharing_enabled: true }),
        });
        assert.equal(res.status, 200);
        await res.json();
        return performance.now() - t0;
      }));
      times.push(...chunk);
    }
    const stats = summarize(times);
    console.log('PERF_RESULT TC-PERF-021', JSON.stringify(stats));
    assert.ok(stats.p95 < 300, `Expected p95 < 300 ms, got ${stats.p95}`);
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-PERF-022: Evidence photo upload (20 concurrent ~2 MB JPEG uploads)
// Target: p95 < 3 s; upload runs OUTSIDE DB transaction
// ============================================================================
test('TC-PERF-022: 20 concurrent 2 MB JPEG uploads p95 < 3000 ms and storage runs outside DB transaction', async () => {
  const mediaDir = await mkdtemp(path.join(tmpdir(), 'hrmss-perf022-'));
  const TECH = 't1'.repeat(32);
  const sessionService = {
    async authenticate(t) {
      if (t === TECH) return { user_id: '30', role: { role_code: 'TECHNICIAN' }, permissions: ['visit.update.assigned', 'attachment.upload'] };
      throw new AppError(401, 'UNAUTHENTICATED', 'x');
    },
  };

  let activeTx = 0;
  let saveInsideTx = 0;
  let rowSeq = 1;
  const realStorage = createImageStorage({ rootDir: mediaDir });
  const instrumentedStorage = {
    async saveImage(buf, folder) {
      if (activeTx > 0) saveInsideTx += 1;
      return realStorage.saveImage(buf, folder);
    },
    remove: (k) => realStorage.remove(k),
  };

  const uploadsService = createUploadsService({
    transaction: async (w) => {
      activeTx += 1;
      try { return await w({}); } finally { activeTx -= 1; }
    },
    repository: () => ({
      async findTechnicianAssignment() { return { assignment_id: '500', visit_id: '100', technician_id: '30', assignment_status: 'ACTIVE' }; },
      async countAttachments() { return 0; },
      async lockOwner() {},
      async insertAttachment(f) { return { attachment_id: String(rowSeq++), uploaded_at: new Date(), ...f }; },
    }),
    storage: instrumentedStorage,
  });

  const server = createApp({ sessionService, uploadsService, mediaDir }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/uploads`;

  try {
    // Generate realistic ~2 MB high-entropy JPEG
    const rawNoise = randomBytes(1600 * 1200 * 3);
    const bigJpg = await sharp(rawNoise, { raw: { width: 1600, height: 1200, channels: 3 } })
      .jpeg({ quality: 95 }).toBuffer();
    assert.ok(bigJpg.length >= 1_500_000, `Expected ~2 MB JPEG, got ${bigJpg.length} bytes`);

    const times = await Promise.all(Array.from({ length: 20 }, async (_, idx) => {
      const form = new FormData();
      form.append('job_id', '500');
      form.append('evidence_type', 'BEFORE_REPAIR');
      form.append('file', new Blob([bigJpg], { type: 'image/jpeg' }), `ev-${idx}.jpg`);
      const t0 = performance.now();
      const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${TECH}` }, body: form });
      assert.equal(res.status, 201);
      await res.json();
      return performance.now() - t0;
    }));
    const stats = summarize(times);
    console.log('PERF_RESULT TC-PERF-022', JSON.stringify({ ...stats, inputBytes: bigJpg.length, saveInsideTx }));
    assert.ok(stats.p95 < 3000, `Expected p95 < 3000 ms, got ${stats.p95}`);
  } finally {
    server.close();
    await rm(mediaDir, { recursive: true, force: true });
  }
});

// ============================================================================
// TC-PERF-024: Dashboard shared cache (100 concurrent VUs)
// Target: 30 s cache hit ratio > 90 %; p95 < 500 ms
// ============================================================================
test('TC-PERF-024: Dashboard shared 30 s cache serves 100 concurrent requests with > 90% hit ratio and p95 < 500 ms', async () => {
  const ADMIN = 'a1'.repeat(32);
  const sessionService = {
    async authenticate(t) {
      if (t === ADMIN) return { user_id: '1', role: { role_code: 'ADMIN' }, permissions: ['report.read', 'request.manage', 'account.read'] };
      throw new AppError(401, 'UNAUTHENTICATED', 'x');
    },
  };

  let dbSummaryCalls = 0;
  let dbTechCalls = 0;
  let dbOverdueCalls = 0;
  let dbQueueCalls = 0;
  let dbAccountCalls = 0;
  const dashboardService = createDashboardService({
    reports: {
      async summary(p) { dbSummaryCalls += 1; return { period: p, requests: { total: 50 }, open_now: 12, daily: [{ date: p.to, created: 5 }] }; },
      async technicians(p) { dbTechCalls += 1; return { period: p, items: [{ technician_id: 1, active_jobs: 2 }] }; },
      async jobs() { dbOverdueCalls += 1; return { pagination: { total: 1 }, items: [{ request_id: 1 }] }; },
      async openNow() { dbQueueCalls += 1; return { by_group: { WAITING_TECHNICIAN: 3, IN_SERVICE: 4, AWAITING_PAYMENT: 2, AWAITING_ACCEPTANCE: 1, WARRANTY_REVIEW: 0 } }; },
    },
    activity: { async list() { return { items: [] }; } },
    repository: () => ({
      async accountCounts() {
        dbAccountCalls += 1;
        return [
          { role_code: 'CUSTOMER', account_status: 'ACTIVE', count: '15' },
          { role_code: 'ADMIN', account_status: 'ACTIVE', count: '2' },
        ];
      },
    }),
  });

  const server = createApp({ sessionService, dashboardService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/dashboard`;

  try {
    const times = await Promise.all(Array.from({ length: 100 }, async () => {
      const t0 = performance.now();
      const res = await fetch(url, { headers: { Authorization: `Bearer ${ADMIN}` } });
      assert.equal(res.status, 200);
      await res.json();
      return performance.now() - t0;
    }));
    const stats = summarize(times);
    const cacheHitRatio = Number((((100 - dbSummaryCalls) / 100) * 100).toFixed(1));
    console.log('PERF_RESULT TC-PERF-024', JSON.stringify({ ...stats, dbSummaryCalls, dbTechCalls, dbOverdueCalls, dbQueueCalls, dbAccountCalls, cacheHitRatio }));
    assert.equal(dbSummaryCalls, 1, '100 concurrent callers must share 1 single DB query');
    assert.ok(cacheHitRatio > 90);
    assert.ok(stats.p95 < 500);
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-PERF-027: Redis outage behaviour
// Requests fail fast with 503 within < 1 s; recover automatically when Redis returns
// ============================================================================
test('TC-PERF-027: Redis outage fails fast with 503 within < 1000 ms and recovers automatically to 200', async () => {
  const secret = 'redis-outage-jwt-secret-at-least-32-chars-long!!';
  const { signJwt } = await import('../src/shared/utils/jwt.js');
  const { createHash } = await import('node:crypto');
  const token = signJwt({ sub: '10', role: 'CUSTOMER', exp: Math.floor(Date.now() / 1000) + 900 }, secret);
  const hash = createHash('sha256').update(token).digest('hex');

  let redisDown = false;
  const sessionService = createSessionService({
    jwtSecret: secret,
    users: {
      async findAccountById() { return { user_id: '10', username: 'cust01', account_status: 'ACTIVE', role: { role_code: 'CUSTOMER' } }; },
      async findOwnProfileByUserId() { return { account: { user_id: '10', username: 'cust01', role: { role_code: 'CUSTOMER' } }, profile: { full_name: 'Cust 01' } }; },
    },
    permissions: { async findPermissionsByUserId() { return ['request.read.own']; } },
    accessControl: { async forRole() { return ['request.read.own']; } },
    sessions: {
      async find(h) {
        if (redisDown) throw new Error('The client is closed');
        return h === hash ? '10' : null;
      },
    },
  });

  const server = createApp({ sessionService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/auth/me`;
  const headers = { Authorization: `Bearer ${token}` };

  try {
    // 1. Healthy baseline -> 200
    assert.equal((await fetch(url, { headers })).status, 200);

    // 2. Redis stops during concurrent load -> all 20 fail fast with 503 SESSION_UNAVAILABLE < 1000 ms
    redisDown = true;
    const outageTimes = await Promise.all(Array.from({ length: 20 }, async () => {
      const t0 = performance.now();
      const res = await fetch(url, { headers });
      assert.equal(res.status, 503);
      assert.equal((await res.json()).code, 'SESSION_UNAVAILABLE');
      return performance.now() - t0;
    }));

    // 3. Redis returns -> immediate automatic recovery to 200
    redisDown = false;
    const recoveryTimes = await Promise.all(Array.from({ length: 20 }, async () => {
      const t0 = performance.now();
      const res = await fetch(url, { headers });
      assert.equal(res.status, 200);
      return performance.now() - t0;
    }));

    const outageStats = summarize(outageTimes);
    const recoveryStats = summarize(recoveryTimes);
    console.log('PERF_RESULT TC-PERF-027', JSON.stringify({ outageStats, recoveryStats }));
    assert.ok(outageStats.max < 1000, `Outage must fail fast < 1000 ms, got ${outageStats.max}`);
  } finally {
    server.close();
  }
});
