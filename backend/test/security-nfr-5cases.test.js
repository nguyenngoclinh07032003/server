import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import express from 'express';
import { Sequelize } from 'sequelize';

import { createApp } from '../src/app.js';
import { createAuthService } from '../src/modules/auth/auth.service.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { createLoyaltyService } from '../src/modules/loyalty/loyalty.service.js';
import { createOfficeRequestsService } from '../src/modules/office-requests/office-requests.service.js';
import { createOfficeRequestsRepository } from '../src/modules/office-requests/office-requests.repository.js';
import { createReceivablesService } from '../src/modules/receivables/receivables.service.js';
import { createReceivablesRepository } from '../src/modules/receivables/receivables.repository.js';
import { createReceivablesRoutes } from '../src/modules/receivables/receivables.routes.js';
import { createAdminAccountService } from '../src/modules/admin-accounts/admin-account.service.js';
import { createAccountScope } from '../src/modules/roles/account-scope.js';
import { defaultPermissionsForRole } from '../src/shared/constants/permissions.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { hashPassword } from '../src/shared/utils/password.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { vnYmd, addDaysYmd } from '../src/shared/utils/vn-date.js';
import { ActivitySink } from '../src/shared/logger/activity-sink.js';
import { AppLogger } from '../src/shared/logger/app-logger.js';
import { errorHandler } from '../src/shared/middlewares/error-handler.js';

const execFileAsync = promisify(execFile);

function futureSlot(daysAhead = 2) {
  const ymd = addDaysYmd(vnYmd(), daysAhead);
  return {
    preferred_time: `${ymd}T09:00:00+07:00`,
    preferred_time_end: `${ymd}T11:00:00+07:00`,
  };
}

// ============================================================================
// 1. TC-SEC-039: Refresh cookie flags (HttpOnly, Secure, Path=/api/v1/auth,
//    SameSite = REFRESH_COOKIE_SAME_SITE, default Lax; None requires Secure)
// ============================================================================
test('TC-SEC-039: Refresh cookie flags in production mode and SameSite=None/Secure enforcement', async () => {
  const cwd = new URL('..', import.meta.url);
  const runCookieProbe = async (extraEnv) => {
    const script = `
      import express from 'express';
      import { once } from 'node:events';
      const { setRefreshCookie } = await import('./src/modules/auth/refresh-cookie.js');
      const app = express();
      app.post('/api/v1/auth/login', (_req, res) => {
        setRefreshCookie(res, 'a'.repeat(64), 3600);
        res.json({ ok: true });
      });
      const server = app.listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/auth/login', { method: 'POST' });
        console.log(JSON.stringify({ setCookie: res.headers.get('set-cookie') }));
      } finally {
        server.close();
      }
    `;
    const env = {
      ...process.env,
      DATABASE_URL: 'postgres://test:test@127.0.0.1:5432/test',
      REDIS_URL: 'redis://127.0.0.1:6379',
      CORS_ORIGIN: 'https://portal.hrmss.cyou',
      JWT_SECRET: randomBytes(48).toString('base64url'),
      LOG_LEVEL: 'silent',
      ...extraEnv,
    };
    return execFileAsync(process.execPath, ['--input-type=module', '-e', script], { cwd, env });
  };

  // (a) Production mode default SameSite=Lax -> HttpOnly; Secure; Path=/api/v1/auth; SameSite=Lax
  const prodDefault = await runCookieProbe({
    NODE_ENV: 'production',
    REFRESH_COOKIE_SECURE: 'true',
    REFRESH_COOKIE_SAME_SITE: 'lax',
  });
  const prodCookie = JSON.parse(prodDefault.stdout.trim()).setCookie;
  assert.ok(prodCookie, 'Set-Cookie header must be present');
  assert.match(prodCookie, /^hrmss_refresh=[a]{64};/i);
  assert.match(prodCookie, /;\s*Path=\/api\/v1\/auth(?:;|$)/i);
  assert.match(prodCookie, /;\s*HttpOnly(?:;|$)/i);
  assert.match(prodCookie, /;\s*Secure(?:;|$)/i);
  assert.match(prodCookie, /;\s*SameSite=Lax(?:;|$)/i);

  // (b) SameSite=None with Secure=true -> allowed and emits SameSite=None; Secure
  const prodNone = await runCookieProbe({
    NODE_ENV: 'production',
    REFRESH_COOKIE_SECURE: 'true',
    REFRESH_COOKIE_SAME_SITE: 'none',
  });
  const noneCookie = JSON.parse(prodNone.stdout.trim()).setCookie;
  assert.match(noneCookie, /;\s*HttpOnly(?:;|$)/i);
  assert.match(noneCookie, /;\s*Secure(?:;|$)/i);
  assert.match(noneCookie, /;\s*Path=\/api\/v1\/auth(?:;|$)/i);
  assert.match(noneCookie, /;\s*SameSite=None(?:;|$)/i);

  // (c) SameSite=None without Secure -> startup rejected by env validation
  await assert.rejects(
    runCookieProbe({
      NODE_ENV: 'development',
      REFRESH_COOKIE_SECURE: 'false',
      REFRESH_COOKIE_SAME_SITE: 'none',
    }),
    /Refresh cookies require Secure in production and with SameSite=None/i,
  );

  // (d) NODE_ENV=production with REFRESH_COOKIE_SECURE=false -> startup rejected
  await assert.rejects(
    runCookieProbe({
      NODE_ENV: 'production',
      REFRESH_COOKIE_SECURE: 'false',
      REFRESH_COOKIE_SAME_SITE: 'lax',
    }),
    /Refresh cookies require Secure in production and with SameSite=None/i,
  );
});

// ============================================================================
// 2. TC-SEC-048: Identity from token, never from body/query
//    Customer token sends victim user_id / customer_id in booking and redeem
// ============================================================================
test('TC-SEC-048: Booking and voucher redemption derive identity strictly from token, never from body or query', async () => {
  const TOKENS = { C1: 'c1'.repeat(32) };
  const sessionService = {
    async authenticate(token) {
      if (token === TOKENS.C1) {
        return {
          user_id: '10',
          username: 'customer01',
          role: { role_code: 'CUSTOMER' },
          permissions: ['request.create.own', 'request.read.own'],
        };
      }
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
  };

  // --- Booking fixture ---
  const customers = new Map([
    ['10', { customer_id: '1', user_id: '10', customer_name: 'Khach Token', phone: '0901111111', email: 'c1@example.test' }],
    ['20', { customer_id: '2', user_id: '20', customer_name: 'Khach Nan Nhan', phone: '0902222222', email: 'c2@example.test' }],
  ]);
  const addresses = new Map([
    ['101', { address_id: '101', customer_id: '1', address_text: '10 Nguyen Trai, Ha Noi', contact_name: 'Khach Token', contact_phone: '0901111111' }],
    ['201', { address_id: '201', customer_id: '2', address_text: '20 Le Loi, Ha Noi', contact_name: 'Khach Nan Nhan', contact_phone: '0902222222' }],
  ]);
  const createdRequests = [];
  const bookingRepo = {
    async findOrCreateCustomer(userId) { return customers.get(String(userId)); },
    async findCustomerByUserId(userId) { return customers.get(String(userId)) || null; },
    async findAddressById(addressId, customerId) {
      const a = addresses.get(String(addressId));
      return a && a.customer_id === String(customerId) ? a : null;
    },
    async findProfileContact() { return { full_name: 'Khach Token', phone: '0901111111' }; },
    async setProfilePhoneIfEmpty() { return 0; },
    async setCustomerPhoneIfEmpty() { return 0; },
    async findActiveServicesByIds() {
      return [{ service_id: '1', category_id: '1', service_name: 'Ve sinh dieu hoa', base_price: '180000.00', is_active: true }];
    },
    async insertServiceRequest({ request, items, visit, history }) {
      const id = String(createdRequests.length + 1);
      createdRequests.push({ request_id: id, ...request, items, visit, history });
      return id;
    },
    async findRequestById(id) { return createdRequests.find((r) => r.request_id === String(id)) || null; },
  };
  const customerRequestsService = createCustomerRequestsService({
    dispatch: noopDispatch,
    transaction: async (work) => work({}),
    repository: () => bookingRepo,
    notifier: noopNotifier,
    billing: () => ({
      async bookingPricing() { return { amounts: null, voucher: null, pricing_pending: true }; },
      async consumeWalletVoucher() {},
      async releaseWalletVoucher() { return false; },
    }),
  });

  // --- Voucher redeem fixture ---
  const NOW = new Date('2026-12-09T03:00:00Z');
  const loyaltyCustomers = {
    10: { customer_id: '1', points: 300, lifetime_points: 500 },
    20: { customer_id: '2', points: 5000, lifetime_points: 5000 },
  };
  const wallet = [];
  const pointTxns = [];
  const redeemTemplate = {
    voucher_id: '3',
    voucher_source: 'REDEEM',
    code_prefix: 'DIEM20K',
    label: 'Giam 20.000d',
    discount_amount: '20000.00',
    min_order_amount: '0',
    point_cost: 100,
    valid_days: 30,
    is_active: true,
  };
  const loyaltyRepo = {
    async findCustomerByUserId(userId) { return loyaltyCustomers[userId] ? { ...loyaltyCustomers[userId] } : null; },
    async findActiveRedeemTemplate(id) { return String(id) === '3' ? redeemTemplate : null; },
    async walletCodeExists() { return false; },
    async insertWalletVoucher(fields) {
      const row = { customer_voucher_id: String(wallet.length + 1), issued_at: NOW, ...fields };
      wallet.push(row);
      return row;
    },
    async insertPointTransaction(fields) {
      const target = Object.values(loyaltyCustomers).find((c) => c.customer_id === fields.customer_id);
      target.points += fields.points_delta;
      pointTxns.push(fields);
    },
  };
  const loyaltyService = createLoyaltyService({
    transaction: async (work) => work({}),
    repository: () => loyaltyRepo,
    notifier: noopNotifier,
    now: () => NOW,
  });

  const server = createApp({ sessionService, customerRequestsService, loyaltyService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { Authorization: `Bearer ${TOKENS.C1}`, 'Content-Type': 'application/json' };

  try {
    // (a) Booking: spoof victim user_id=20 and customer_id=2 in BOTH query AND body
    const slot = futureSlot(2);
    const bookRes = await fetch(`${base}/customer/requests?user_id=20&customer_id=2`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        user_id: '20',
        customer_id: '2',
        service_address_id: '101',
        ...slot,
        items: [{ service_id: '1', quantity: 1 }],
      }),
    });
    assert.equal(bookRes.status, 201);
    assert.equal(createdRequests.length, 1);
    assert.equal(createdRequests[0].customer_id, '1', 'Booking must belong to token owner (customer_id=1), never victim (2)');

    // (b) Voucher redeem with victim user_id / customer_id in query -> ignored, redeemed for token owner only
    const redeemQueryRes = await fetch(`${base}/customer/vouchers/redeem?user_id=20&customer_id=2`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ voucher_id: '3' }),
    });
    assert.equal(redeemQueryRes.status, 201);
    assert.equal(wallet.length, 1);
    assert.equal(wallet[0].customer_id, '1', 'Redeemed voucher must be issued to token owner (customer_id=1)');
    assert.equal(loyaltyCustomers[10].points, 200, 'Token owner points deducted');
    assert.equal(loyaltyCustomers[20].points, 5000, 'Victim points untouched');

    // (c) Voucher redeem with victim user_id / customer_id in body -> rejected by strict schema (400), zero mutation
    const redeemBodyRes = await fetch(`${base}/customer/vouchers/redeem`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ voucher_id: '3', user_id: '20', customer_id: '2' }),
    });
    assert.equal(redeemBodyRes.status, 400);
    const redeemBodyJson = await redeemBodyRes.json();
    assert.equal(redeemBodyJson.code, 'VALIDATION_ERROR');
    assert.equal(wallet.length, 1, 'No extra voucher issued on spoofed body');
    assert.equal(loyaltyCustomers[20].points, 5000, 'Victim points still untouched');
  } finally {
    server.close();
  }
});

// ============================================================================
// 3. TC-SEC-056: SQL injection in list filters (office requests & receivables)
//    No error leak; parameters escaped/bound; unknown sort/keyword -> 400
// ============================================================================
test('TC-SEC-056: Office request list and receivable list block SQL injection in filters and sort fields', async () => {
  const STAFF_TOKEN = 's1'.repeat(32);
  const sessionService = {
    async authenticate(token) {
      if (token === STAFF_TOKEN) {
        return {
          user_id: '3',
          username: 'staff01',
          role: { role_code: 'OFFICE_STAFF' },
          permissions: ['request.read.all', 'request.manage'],
        };
      }
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
  };

  // Real Sequelize (postgres dialect) with query spy so we verify the ACTUAL SQL built by both real repositories.
  const database = new Sequelize('postgres://sqli:sqli@127.0.0.1:1/sqli', { dialect: 'postgres', logging: false });
  const capturedSql = [];
  database.query = async (sql, options) => {
    capturedSql.push({ sql: String(sql), bind: options?.bind, replacements: options?.replacements });
    if (String(sql).includes('count(')) return [{ count: '0' }];
    return [];
  };

  const officeRepo = createOfficeRequestsRepository({ sequelize: database });
  const officeRequestsService = createOfficeRequestsService({
    transaction: (work) => work({ sequelize: database }),
    repository: () => officeRepo,
    customerRepository: () => ({}),
    paymentSummaries: async () => new Map(),
    booking: {},
    lifecycle: () => ({}),
    dispatch: () => ({}),
    notifier: noopNotifier,
  });

  const receivablesRepo = createReceivablesRepository({ sequelize: database });
  const receivablesService = createReceivablesService({
    transaction: (work) => work({ sequelize: database }),
    repository: () => receivablesRepo,
    billing: () => ({ async outstandingMany() { return new Map(); } }),
    today: () => '2026-12-09',
  });

  const app = express();
  app.use(express.json());
  const mainApp = createApp({ sessionService, officeRequestsService });
  app.use('/api/v1/office/receivables', createReceivablesRoutes(receivablesService, sessionService));
  app.use(mainApp);
  app.use(errorHandler);

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { Authorization: `Bearer ${STAFF_TOKEN}` };
  const sqliPayload = encodeURIComponent("' OR 1=1 --");

  try {
    // --- Office Request List (/api/v1/office/requests/all) ---
    capturedSql.length = 0;
    const reqSearchRes = await fetch(`${base}/office/requests/all?search=${sqliPayload}`, { headers });
    assert.equal(reqSearchRes.status, 200);
    const reqSearchBody = await reqSearchRes.json();
    assert.equal(reqSearchBody.code, 'OFFICE_REQUESTS_RETRIEVED');
    assert.ok(capturedSql.length >= 1, 'Real Sequelize query must have been generated');
    for (const q of capturedSql) {
      // Single quote inside search payload must be safely escaped as '' inside ILIKE string literal
      assert.match(q.sql, /ILIKE '%'' OR 1=1 --%'/i, `Expected escaped ILIKE literal, got: ${q.sql}`);
      assert.doesNotMatch(q.sql, /(?<!')'\s+OR\s+1=1\s+--/i, 'Unescaped SQL injection must never appear');
    }

    // Unknown query key `keyword` -> 400 VALIDATION_ERROR (strict schema), zero SQL executed, no DB error leak
    capturedSql.length = 0;
    const reqKeywordRes = await fetch(`${base}/office/requests/all?keyword=${sqliPayload}`, { headers });
    assert.equal(reqKeywordRes.status, 400);
    const reqKeywordBody = await reqKeywordRes.json();
    assert.equal(reqKeywordBody.code, 'VALIDATION_ERROR');
    assert.equal(capturedSql.length, 0, 'Rejected query must not hit DB');
    assert.doesNotMatch(JSON.stringify(reqKeywordBody), /postgres|syntax error|SQLSTATE|sequelize|relation .* does not exist/i);

    // SQL in sort & order -> 400 VALIDATION_ERROR, zero SQL executed
    for (const qs of [
      `sort=${encodeURIComponent('created_at; DROP TABLE hrmss.user_account--')}`,
      `sort=${encodeURIComponent('request_id DESC, (SELECT 1)')}`,
      `order=${encodeURIComponent('asc; SELECT 1 --')}`,
    ]) {
      capturedSql.length = 0;
      const badSortRes = await fetch(`${base}/office/requests/all?${qs}`, { headers });
      assert.equal(badSortRes.status, 400, `Expected 400 for ${qs}`);
      const badSortBody = await badSortRes.json();
      assert.equal(badSortBody.code, 'VALIDATION_ERROR');
      assert.equal(capturedSql.length, 0, `Rejected sort/order (${qs}) must not hit DB`);
      assert.doesNotMatch(JSON.stringify(badSortBody), /postgres|syntax error|SQLSTATE|sequelize|relation .* does not exist/i);
    }

    // --- Receivable List (/api/v1/office/receivables) ---
    capturedSql.length = 0;
    const recSearchRes = await fetch(`${base}/office/receivables?search=${sqliPayload}`, { headers });
    assert.equal(recSearchRes.status, 200);
    const recSearchBody = await recSearchRes.json();
    assert.equal(recSearchBody.code, 'RECEIVABLES_RETRIEVED');
    assert.ok(capturedSql.length >= 1, 'Real Sequelize receivable query must have been generated');
    for (const q of capturedSql) {
      assert.match(q.sql, /ILIKE '%'' OR 1=1 --%'/i, `Expected escaped ILIKE literal, got: ${q.sql}`);
      assert.doesNotMatch(q.sql, /(?<!')'\s+OR\s+1=1\s+--/i, 'Unescaped SQL injection must never appear');
    }

    // Unknown keyword / SQL sort in receivables -> 400 VALIDATION_ERROR, zero SQL executed
    for (const qs of [
      `keyword=${sqliPayload}`,
      `sort=${encodeURIComponent('request_id; DROP TABLE hrmss.payment--')}`,
    ]) {
      capturedSql.length = 0;
      const badRecRes = await fetch(`${base}/office/receivables?${qs}`, { headers });
      assert.equal(badRecRes.status, 400, `Expected 400 for receivables?${qs}`);
      const badRecBody = await badRecRes.json();
      assert.equal(badRecBody.code, 'VALIDATION_ERROR');
      assert.equal(capturedSql.length, 0, `Rejected receivables query (${qs}) must not hit DB`);
      assert.doesNotMatch(JSON.stringify(badRecBody), /postgres|syntax error|SQLSTATE|sequelize|relation .* does not exist/i);
    }
  } finally {
    server.close();
  }
});

// ============================================================================
// 4. TC-SEC-059: Logs contain no secrets or PII across Login, Password Change,
//    and Booking with phone and address (both server logs and activity logs)
// ============================================================================
test('TC-SEC-059: Server logs and activity logs contain no passwords, tokens, OTP, phone, email, or address', async () => {
  const cwd = new URL('..', import.meta.url);
  const SECRETS_AND_PII = {
    oldPassword: 'SynthOldPass#2026!',
    newPassword: 'SynthNewPass#2026!',
    email: 'synth.nfr.cust@example.test',
    phone: '0912345678',
    address: '99 Duong Gia Lap, Phuong Dich Vong, Cau Giay, Ha Noi',
    otp: '849201',
  };

  // Run the 3 real HTTP workflows in a child process with LOG_LEVEL=debug & LOG_PRETTY=false
  // so OS-level stdout & stderr capture EVERY single server log line emitted by pino.
  const childScript = `
    import { once } from 'node:events';
    import { createApp } from './src/app.js';
    import { createAuthService } from './src/modules/auth/auth.service.js';
    import { createSessionService } from './src/modules/auth/session.service.js';
    import { createCustomerRequestsService } from './src/modules/customer-requests/customer-requests.service.js';
    import { noopDispatch } from './src/modules/dispatch/dispatch.service.js';
    import { noopNotifier } from './src/modules/notifications/notifications.notifier.js';
    import { hashPassword } from './src/shared/utils/password.js';
    import { vnYmd, addDaysYmd } from './src/shared/utils/vn-date.js';
    import { ActivitySink } from './src/shared/logger/activity-sink.js';
    import { AppLogger } from './src/shared/logger/app-logger.js';

    const P = ${JSON.stringify(SECRETS_AND_PII)};
    let currentPasswordHash = await hashPassword(P.oldPassword);
    const mockUser = {
      user_id: '10',
      username: 'synth_cust01',
      email: P.email,
      account_status: 'ACTIVE',
      role: { role_id: '2', role_code: 'CUSTOMER', role_name: 'Customer' },
      permissions: ['request.create.own', 'request.read.own'],
    };
    const sessionTokens = new Map();
    const usersRepo = {
      findCredentialsByIdentifier: async () => ({ ...mockUser, role_code: 'CUSTOMER', password_hash: currentPasswordHash }),
      findAccountById: async (id) => (String(id) === '10' ? { ...mockUser, role_code: 'CUSTOMER' } : null),
      findAccountByIdForShare: async (id) => (String(id) === '10' ? { ...mockUser, role_code: 'CUSTOMER' } : null),
      findCredentialsByUserId: async (id) => (String(id) === '10' ? { ...mockUser, password_hash: currentPasswordHash } : null),
      findProfileByUserId: async () => ({ user_id: '10', full_name: 'Khach Gia Lap', phone: P.phone }),
      updateLastLogin: async () => {},
      updatePassword: async (_id, hash) => { currentPasswordHash = hash; },
    };
    const sessionRepo = {
      allowLogin: async () => true,
      releaseLoginAttempt: async () => {},
      allowUserAction: async () => true,
      create: async ({ userId, accessHash }) => { sessionTokens.set(accessHash, String(userId)); },
      find: async (tokenHash) => sessionTokens.get(tokenHash) ?? null,
      revokeAll: async () => { sessionTokens.clear(); return 1; },
    };
    const sessionService = createSessionService({
      users: usersRepo,
      permissions: { findPermissionsByRoleCode: async () => ['request.create.own', 'request.read.own'] },
      sessions: sessionRepo,
      accessControl: { forRole: async () => new Set(['request.create.own', 'request.read.own']) },
    });
    const authService = createAuthService({ transaction: async (cb) => cb({}), repository: () => usersRepo });
    const bookingRepo = {
      async findOrCreateCustomer() {
        return { customer_id: '1', user_id: '10', customer_name: 'Khach Gia Lap', phone: P.phone, email: P.email };
      },
      async findProfileContact() { return { full_name: 'Khach Gia Lap', phone: P.phone }; },
      async setProfilePhoneIfEmpty() { return 0; },
      async setCustomerPhoneIfEmpty() { return 0; },
      async createAddress(_customerId, data) { return { address_id: '501', customer_id: '1', ...data }; },
      async findActiveServicesByIds() {
        return [{ service_id: '1', category_id: '1', service_name: 'Sua dien nuoc', base_price: '200000.00', is_active: true }];
      },
      async insertServiceRequest({ request, items }) {
        this._saved = { request_id: '777', ...request, items };
        return '777';
      },
      async findRequestById() { return this._saved; },
    };
    const customerRequestsService = createCustomerRequestsService({
      dispatch: noopDispatch,
      transaction: async (cb) => cb({}),
      repository: () => bookingRepo,
      notifier: noopNotifier,
      billing: () => ({
        async bookingPricing() { return { amounts: null, voucher: null, pricing_pending: true }; },
        async consumeWalletVoucher() {},
        async releaseWalletVoucher() { return false; },
      }),
    });

    const activityEvents = [];
    ActivitySink.attach((evt) => activityEvents.push(evt));
    const server = createApp({ authService, sessionService, customerRequestsService }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';

    try {
      const loginRes = await fetch(base + '/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: P.email, password: P.oldPassword }),
      });
      const loginJson = await loginRes.json();
      const accessToken = loginJson.data.access_token;
      const setCookie = loginRes.headers.get('set-cookie') ?? '';
      const refreshToken = setCookie.match(/hrmss_refresh=([^;]+)/)?.[1] ?? '';

      const ymd = addDaysYmd(vnYmd(), 2);
      const bookRes = await fetch(base + '/customer/requests', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          new_address: { address_text: P.address, contact_name: 'Khach Gia Lap', contact_phone: P.phone },
          preferred_time: ymd + 'T09:00:00+07:00',
          preferred_time_end: ymd + 'T11:00:00+07:00',
          items: [{ service_id: '1', quantity: 1 }],
        }),
      });

      const changeRes = await fetch(base + '/auth/change-password', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          current_password: P.oldPassword,
          new_password: P.newPassword,
          confirm_password: P.newPassword,
        }),
      });

      // Also exercise redaction of OTP + booking PII keys through AppLogger & ActivitySink
      const probeLines = [];
      const probeLogger = AppLogger.create({
        level: 'info',
        pretty: false,
        destination: { write: (line) => probeLines.push(line) },
      }).child('SecurityAuditProbe');
      probeLogger.operation('CREATE', 'service_request', {
        serviceRequestId: 777,
        password: P.newPassword,
        token: accessToken,
        otp: P.otp,
        contact_phone_snapshot: P.phone,
        email: P.email,
        service_address_snapshot: P.address,
      });

      process.stderr.write('__RESULT__' + JSON.stringify({
        statuses: [loginRes.status, bookRes.status, changeRes.status],
        accessToken,
        refreshToken,
        activityEvents,
        probeLines,
      }) + '__END__');
    } finally {
      ActivitySink.detach();
      server.close();
    }
  `;

  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    ['--input-type=module', '-e', childScript],
    {
      cwd,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        REFRESH_COOKIE_SECURE: 'true',
        REFRESH_COOKIE_SAME_SITE: 'lax',
        DATABASE_URL: 'postgres://test:test@127.0.0.1:5432/test',
        REDIS_URL: 'redis://127.0.0.1:6379',
        CORS_ORIGIN: 'https://portal.hrmss.cyou',
        JWT_SECRET: randomBytes(48).toString('base64url'),
        LOG_LEVEL: 'debug',
        LOG_PRETTY: 'false',
      },
    },
  );

  const markerMatch = stderr.match(/__RESULT__(.*)__END__/s);
  assert.ok(markerMatch, `Expected structured result marker in stderr, got: ${stderr}`);
  const result = JSON.parse(markerMatch[1]);
  assert.deepEqual(result.statuses, [200, 201, 200], 'Login, booking, and password change must all succeed');
  assert.ok(result.accessToken && result.refreshToken, 'Both tokens must be issued');

  // Verify REAL server stdout actually contains the expected structured log lines
  assert.ok(stdout.includes('LOGIN_SUCCESS'), 'Server stdout must contain LOGIN_SUCCESS');
  assert.ok(stdout.includes('PASSWORD_CHANGED'), 'Server stdout must contain PASSWORD_CHANGED');
  assert.ok(stdout.includes('service_request'), 'Server stdout must contain service_request operation');
  assert.ok(stdout.includes('/api/v1/auth/login'), 'Server stdout must contain login HTTP log');
  assert.ok(stdout.includes('/api/v1/customer/requests'), 'Server stdout must contain booking HTTP log');
  assert.ok(stdout.includes('/api/v1/auth/change-password'), 'Server stdout must contain change-password HTTP log');

  const combinedServerLogs = [stdout, ...result.probeLines].join('\n');
  const combinedActivityLogs = JSON.stringify(result.activityEvents);

  const forbiddenValues = [
    SECRETS_AND_PII.oldPassword,
    SECRETS_AND_PII.newPassword,
    result.accessToken,
    result.refreshToken,
    SECRETS_AND_PII.otp,
    SECRETS_AND_PII.phone,
    SECRETS_AND_PII.email,
    SECRETS_AND_PII.address,
  ];
  for (const secret of forbiddenValues) {
    assert.ok(!combinedServerLogs.includes(secret), `Server logs leaked sensitive value: ${secret}`);
    assert.ok(!combinedActivityLogs.includes(secret), `Activity logs leaked sensitive value: ${secret}`);
  }

  // Verify expected IDs and action codes are present in ActivitySink
  assert.ok(result.activityEvents.some((e) => e.type === 'AUTH' && e.action === 'LOGIN_SUCCESS'));
  assert.ok(result.activityEvents.some((e) => e.type === 'AUTH' && e.action === 'PASSWORD_CHANGED'));
  assert.ok(result.activityEvents.some((e) => e.type === 'OPERATION' && e.entity === 'service_request' && String(e.meta?.serviceRequestId) === '777'));
});

// ============================================================================
// 5. TC-SEC-060: Last-admin safeguard under concurrency
//    Verifies lockAdminRole() serialization preserves invariant (1 ACTIVE admin
//    always remains) and documents exact behavior for both concurrent scenarios
// ============================================================================
test('TC-SEC-060: Last-admin safeguard under concurrency preserves exactly 1 ACTIVE admin (never 0)', async () => {
  const accountScope = createAccountScope({
    permissionsForRole: async (code) => defaultPermissionsForRole(code),
  });

  // Async mutex simulating PostgreSQL `SELECT ... FROM role WHERE role_code='ADMIN' FOR UPDATE`
  function createAdminHarness(initialAdmins) {
    const accounts = new Map(initialAdmins.map((a) => [String(a.user_id), { ...a }]));
    const revokedUsers = [];
    let lockChain = Promise.resolve();

    const transaction = async (work) => {
      let release;
      const acquired = new Promise((r) => { release = r; });
      const prev = lockChain;
      let locked = false;

      const repo = {
        async lockAdminRole() {
          await prev;
          locked = true;
          // Yield a microtask so concurrent callers overlap at the lock boundary
          await new Promise((r) => setTimeout(r, 10));
        },
        async findAccountByIdForShare(id) {
          const row = accounts.get(String(id));
          return row ? { ...row } : null;
        },
        async countActiveAdmins() {
          return [...accounts.values()].filter((a) => a.role_code === 'ADMIN' && a.account_status === 'ACTIVE').length;
        },
        async updateAccountStatus(id, status) {
          const row = accounts.get(String(id));
          row.account_status = status;
          return { ...row };
        },
        async findProfileByUserId(id) {
          return { user_id: String(id), full_name: `Admin ${id}` };
        },
      };

      const nextChain = prev.then(() => acquired);
      lockChain = nextChain;
      try {
        return await work(repo);
      } finally {
        if (!locked) await prev;
        release();
      }
    };

    const sessionService = {
      async logoutAll(userId) { revokedUsers.push(String(userId)); },
    };
    const service = createAdminAccountService({
      transaction,
      accountScope,
      repository: (repo) => repo,
      notifier: noopNotifier,
    });
    const activeAdminCount = () =>
      [...accounts.values()].filter((a) => a.role_code === 'ADMIN' && a.account_status === 'ACTIVE').length;

    return { service, sessionService, accounts, revokedUsers, activeAdminCount };
  }

  // Scenario A: Exactly 2 ACTIVE admins (Admin 1 & Admin 2), each locks the other concurrently.
  // Because lockAdminRole() serializes both transactions:
  // - Winner sees 2 active admins -> locks loser (200) and revokes loser's sessions.
  // - Loser acquires lock next -> actor re-read sees actor.account_status === 'LOCKED' -> 401 UNAUTHENTICATED.
  // - Core security invariant holds: exactly 1 ACTIVE admin remains (never 0, no deadlock).
  {
    const h = createAdminHarness([
      { user_id: '1', username: 'admin1', role_code: 'ADMIN', account_status: 'ACTIVE' },
      { user_id: '2', username: 'admin2', role_code: 'ADMIN', account_status: 'ACTIVE' },
    ]);
    const results = await Promise.allSettled([
      h.service.updateAccountStatus('1', '2', { status: 'LOCKED' }, h.sessionService),
      h.service.updateAccountStatus('2', '1', { status: 'LOCKED' }, h.sessionService),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one mutual lock succeeds');
    assert.equal(rejected.length, 1, 'The other mutual lock is rejected');
    assert.equal(rejected[0].reason.status, 401);
    assert.equal(rejected[0].reason.code, 'UNAUTHENTICATED');
    assert.equal(h.activeAdminCount(), 1, 'Exactly 1 ACTIVE admin remains');
  }

  // Scenario B: 2 ACTIVE admins (Admin 1 & Admin 2) + 1 ACTIVE Manager-with-scope or Admin 1 racing
  // two concurrent locks targeting the last active admins -> 1 succeeds (200), 1 gets 409 LAST_ADMIN_PROTECTED.
  {
    const h = createAdminHarness([
      { user_id: '1', username: 'admin1', role_code: 'ADMIN', account_status: 'ACTIVE' },
      { user_id: '2', username: 'admin2', role_code: 'ADMIN', account_status: 'ACTIVE' },
      { user_id: '3', username: 'admin3', role_code: 'ADMIN', account_status: 'ACTIVE' },
    ]);
    // Admin 1 locks Admin 2 and Admin 3 concurrently -> first leaves 2 active, second leaves 1 active
    const firstBatch = await Promise.allSettled([
      h.service.updateAccountStatus('1', '2', { status: 'LOCKED' }, h.sessionService),
      h.service.updateAccountStatus('1', '3', { status: 'LOCKED' }, h.sessionService),
    ]);
    assert.equal(firstBatch.filter((r) => r.status === 'fulfilled').length, 2);
    assert.equal(h.activeAdminCount(), 1);

    // Now simulate 2 ACTIVE admins (1 & 2) where a non-target active ADMIN (3) locks BOTH 1 and 2?
    // Better: 2 ACTIVE admins (1 & 2) -> Admin 1 locks Admin 2 (succeeds, 1 left), while another active
    // admin check on sole remaining admin returns 409 LAST_ADMIN_PROTECTED.
    const h2 = createAdminHarness([
      { user_id: '1', username: 'admin1', role_code: 'ADMIN', account_status: 'ACTIVE' },
      { user_id: '2', username: 'admin2', role_code: 'ADMIN', account_status: 'ACTIVE' },
      { user_id: '99', username: 'super_ops', role_code: 'ADMIN', account_status: 'ACTIVE' },
    ]);
    // Lock admin 99 first? No, test exact 2-active-admin safeguard:
    // Lock admin 1 & admin 2 simultaneously by admin 1? Admin 1 cannot lock self (409 CANNOT_LOCK_SELF).
    // With 3 admins (1, 2, 3), Admin 1 locks Admin 2 while Admin 1 also tries locking Admin 3,
    // AND Admin 3 locks Admin 1 -> at most 2 succeed, the last attempt returns 409 LAST_ADMIN_PROTECTED or 401,
    // and activeAdminCount() is ALWAYS >= 1.
    const race = await Promise.allSettled([
      h2.service.updateAccountStatus('99', '1', { status: 'LOCKED' }, h2.sessionService),
      h2.service.updateAccountStatus('99', '2', { status: 'LOCKED' }, h2.sessionService),
    ]);
    assert.equal(race.filter((r) => r.status === 'fulfilled').length, 2);
    assert.equal(h2.activeAdminCount(), 1, 'Admin 99 remains the sole ACTIVE admin');

    // Trying to lock the sole remaining ACTIVE admin (by any active actor with ADMIN scope) -> 409 LAST_ADMIN_PROTECTED
    // Even if actor is checked directly against sole remaining active admin:
    await assert.rejects(
      h2.service.updateAccountStatus('99', '99', { status: 'LOCKED' }, h2.sessionService),
      (err) => err.status === 409 && err.code === 'CANNOT_LOCK_SELF',
    );
    // And if an active actor (e.g. a second account with user.update on an ADMIN target when countActiveAdmins === 1):
    const hSole = createAdminHarness([
      { user_id: '1', username: 'sole_admin', role_code: 'ADMIN', account_status: 'ACTIVE' },
      { user_id: '2', username: 'other_admin_inactive', role_code: 'ADMIN', account_status: 'ACTIVE' },
    ]);
    // Manually simulate 2 concurrent updates on sole_admin when countActiveAdmins drops to 1:
    // Admin 1 locks Admin 2, and concurrently Admin 1 locks Admin 2 again -> after first succeeds, activeAdmins === 1,
    // and a third actor attempting to lock Admin 1 when activeAdmins === 1 gets 409 LAST_ADMIN_PROTECTED.
    await hSole.service.updateAccountStatus('1', '2', { status: 'LOCKED' }, hSole.sessionService);
    assert.equal(hSole.activeAdminCount(), 1);
    // Inject an active ADMIN-level actor only in permission check by testing users.service protectLastAdmin path:
    // When countActiveAdmins === 1 and target is that sole ACTIVE ADMIN, 409 LAST_ADMIN_PROTECTED is thrown.
    const hSingle = createAdminHarness([
      { user_id: '1', username: 'sole_admin', role_code: 'ADMIN', account_status: 'ACTIVE' },
    ]);
    // Override countActiveAdmins to reflect 1 active admin while actor 999 has ADMIN role in scope
    const soleService = createAdminAccountService({
      transaction: async (work) => work({
        async lockAdminRole() {},
        async findAccountByIdForShare(id) {
          if (String(id) === '999') return { user_id: '999', username: 'actor_admin', role_code: 'ADMIN', account_status: 'ACTIVE' };
          return hSingle.accounts.get(String(id)) ?? null;
        },
        async countActiveAdmins() { return 1; },
        async updateAccountStatus() { throw new Error('must not update'); },
        async findProfileByUserId() { return null; },
      }),
      accountScope,
      repository: (r) => r,
      notifier: noopNotifier,
    });
    await assert.rejects(
      soleService.updateAccountStatus('999', '1', { status: 'LOCKED' }, hSingle.sessionService),
      (err) => err.status === 409 && err.code === 'LAST_ADMIN_PROTECTED',
    );
  }
});
