import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';

import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { createBillingService } from '../src/modules/billing/billing.service.js';
import { createUploadsService } from '../src/modules/uploads/uploads.service.js';
import { createRoleService } from '../src/modules/roles/role.service.js';
import { createAccessControl } from '../src/modules/roles/access-control.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { createImageStorage } from '../src/shared/utils/image-storage.js';
import { ATTACHMENT_MEDIA_PATH } from '../src/shared/utils/attachment-media.js';
import { signJwt } from '../src/shared/utils/jwt.js';
import { hashPassword } from '../src/shared/utils/password.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { vnYmd, addDaysYmd } from '../src/shared/utils/vn-date.js';

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

// ============================================================================
// TC-SEC-037: Access token cannot be forged (re-signed with another key,
// alg="none", and role is always re-read from DB on existing valid token)
// ============================================================================
test('TC-SEC-037: Forged JWTs (wrong key & alg=none) return 401; role is re-read from DB', async () => {
  const secret = 'test-jwt-secret-must-be-at-least-32-bytes-long!!';
  const attackerSecret = 'attacker-secret-also-at-least-32-bytes-long!!!!!';
  const passwordHash = await hashPassword('CustomerPass#2026!');

  let dbRole = { role_id: '2', role_code: 'CUSTOMER', role_name: 'Customer' };
  const sessionStore = new Map();
  const usersRepo = {
    async findCredentialsByIdentifier() {
      return {
        user_id: '10',
        username: 'cust01',
        email: 'cust01@example.test',
        account_status: 'ACTIVE',
        password_hash: passwordHash,
        role: dbRole,
        role_code: dbRole.role_code,
      };
    },
    async findAccountById(id) {
      if (String(id) !== '10') return null;
      return { user_id: '10', username: 'cust01', email: 'cust01@example.test', account_status: 'ACTIVE', role: dbRole };
    },
    async findOwnProfileByUserId(id) {
      if (String(id) !== '10') return null;
      return {
        account: { user_id: '10', username: 'cust01', email: 'cust01@example.test', account_status: 'ACTIVE', role: dbRole },
        profile: { full_name: 'Customer 01' },
      };
    },
    async updateLastLogin() {},
  };
  const sessionService = createSessionService({
    jwtSecret: secret,
    users: usersRepo,
    permissions: { async findPermissionsByUserId() { return dbRole.role_code === 'MANAGER' ? ['request.manage'] : ['request.read.own']; } },
    accessControl: { async forRole(code) { return code === 'MANAGER' ? ['request.manage'] : ['request.read.own']; } },
    sessions: {
      async allowLogin() { return true; },
      async releaseLoginAttempt() {},
      async create({ accessHash, userId }) { sessionStore.set(accessHash, String(userId)); },
      async find(hash) { return sessionStore.get(hash) ?? null; },
    },
  });

  const server = createApp({ sessionService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  try {
    // Login to get a real valid customer token
    const loginRes = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'cust01', password: 'CustomerPass#2026!' }),
    });
    assert.equal(loginRes.status, 200);
    const validToken = (await loginRes.json()).data.access_token;

    // 1. Tamper payload (role -> ADMIN, sub -> 1) and re-sign with attacker's key
    const wrongKeyToken = jwt.sign(
      { sub: '1', role: 'ADMIN', exp: Math.floor(Date.now() / 1000) + 900 },
      attackerSecret,
      { algorithm: 'HS256' },
    );
    const wrongKeyRes = await fetch(`${base}/auth/me`, { headers: { Authorization: `Bearer ${wrongKeyToken}` } });
    assert.equal(wrongKeyRes.status, 401);
    assert.equal((await wrongKeyRes.json()).code, 'UNAUTHENTICATED');

    // 2. Forge JWT with alg="none" (both empty signature and fake signature)
    const noneHeader = b64url({ alg: 'none', typ: 'JWT' });
    const nonePayload = b64url({ sub: '10', role: 'ADMIN', exp: Math.floor(Date.now() / 1000) + 900 });
    for (const algNoneToken of [`${noneHeader}.${nonePayload}.`, `${noneHeader}.${nonePayload}.fakesig`]) {
      const noneRes = await fetch(`${base}/auth/me`, { headers: { Authorization: `Bearer ${algNoneToken}` } });
      assert.equal(noneRes.status, 401);
      assert.equal((await noneRes.json()).code, 'UNAUTHENTICATED');
    }

    // 3. Valid token signed by server -> DB role change is reflected immediately on the same token
    const beforeMe = await fetch(`${base}/auth/me`, { headers: { Authorization: `Bearer ${validToken}` } });
    assert.equal(beforeMe.status, 200);
    assert.equal((await beforeMe.json()).data.account.role.role_code, 'CUSTOMER');

    dbRole = { role_id: '3', role_code: 'MANAGER', role_name: 'Manager' };
    const afterMe = await fetch(`${base}/auth/me`, { headers: { Authorization: `Bearer ${validToken}` } });
    assert.equal(afterMe.status, 200);
    assert.equal((await afterMe.json()).data.account.role.role_code, 'MANAGER', 'Role must be re-read from DB on every request');
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-SEC-044: IDOR on technician jobs (GET detail, POST upload, POST quotation)
// Technician B attempts all 3 actions on Technician A's job -> 404 JOB_NOT_FOUND
// ============================================================================
test('TC-SEC-044: IDOR on technician jobs rejects GET detail, upload, and quotation by another technician', async () => {
  const TOKENS = { TECH_A: 'a1'.repeat(32), TECH_B: 'b2'.repeat(32) };
  const accounts = {
    [TOKENS.TECH_A]: { user_id: '54', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned', 'attachment.upload'] },
    [TOKENS.TECH_B]: { user_id: '55', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned', 'attachment.upload'] },
  };
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
  };

  const reqObj = {
    request_id: '9', request_code: 'REQ-9', request_status: 'IN_PROGRESS',
    service_address_snapshot: '1 Le Loi', contact_name_snapshot: 'customer01', contact_phone_snapshot: '0900000001',
    items: [{ request_service_id: '1', service_id: '1', service_name_snapshot: 'Sua dieu hoa', selected_price: '200000' }],
    quotations: [],
  };
  const visitObj = { visit_id: '5', request_id: '9', visit_number: '1', visit_status: 'IN_PROGRESS', request: reqObj, diagnoses: [], material_usages: [] };
  const jobA = { assignment_id: '3', visit_id: '5', technician_id: '54', assignment_role: 'LEAD', assignment_status: 'ACTIVE', visit: visitObj };

  const techRepo = {
    async findJob(id) { return String(id) === '3' ? jobA : null; },
    async insertQuotation() { throw new Error('must not insert quotation for IDOR'); },
    async changeRequestStatus() { throw new Error('must not change status for IDOR'); },
  };
  const technicianJobsService = createTechnicianJobsService({
    transaction: async (w) => w({}),
    repository: () => techRepo,
    notifier: noopNotifier,
    dispatch: noopDispatch,
  });

  const uploadRows = [];
  const storageCalls = [];
  const uploadsService = createUploadsService({
    transaction: async (w) => w({}),
    repository: () => ({
      async findTechnicianAssignment(id, techId) {
        return String(id) === '3' && String(techId) === '54'
          ? { assignment_id: '3', visit_id: '5', technician_id: '54', assignment_status: 'ACTIVE' }
          : null;
      },
      async countAttachments() { return uploadRows.length; },
      async lockOwner() {},
      async insertAttachment(row) { uploadRows.push(row); return row; },
    }),
    storage: {
      async saveImage(buf, folder) { storageCalls.push({ buf, folder }); return { storage_key: 'attachments/visits/5/00000000-0000-4000-8000-000000000001.webp', mime_type: 'image/webp', file_size: buf.length }; },
      async remove() {},
    },
  });

  const server = createApp({ sessionService, technicianJobsService, uploadsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);

  try {
    // 1. Tech B GET /technician/jobs/3 -> 404 JOB_NOT_FOUND
    const getRes = await fetch(`${base}/technician/jobs/3`, { headers: { Authorization: `Bearer ${TOKENS.TECH_B}` } });
    assert.equal(getRes.status, 404);
    assert.equal((await getRes.json()).code, 'JOB_NOT_FOUND');

    // 2. Tech B POST /uploads with job_id=3 -> 404 JOB_NOT_FOUND, nothing stored
    const form = new FormData();
    form.append('job_id', '3');
    form.append('evidence_type', 'BEFORE_REPAIR');
    form.append('file', new Blob([JPEG]), 'photo.jpg');
    const upRes = await fetch(`${base}/uploads`, { method: 'POST', headers: { Authorization: `Bearer ${TOKENS.TECH_B}` }, body: form });
    assert.equal(upRes.status, 404);
    assert.equal((await upRes.json()).code, 'JOB_NOT_FOUND');
    assert.equal(storageCalls.length, 0);
    assert.equal(uploadRows.length, 0);

    // 3. Tech B POST /technician/jobs/3/quotation -> 404 JOB_NOT_FOUND, nothing inserted
    const quoteRes = await fetch(`${base}/technician/jobs/3/quotation`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKENS.TECH_B}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ item_type: 'LABOR', description_snapshot: 'Cong sua', quantity: 1, unit_price: 150000 }],
      }),
    });
    assert.equal(quoteRes.status, 404);
    assert.equal((await quoteRes.json()).code, 'JOB_NOT_FOUND');
    assert.equal(reqObj.quotations.length, 0);
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-SEC-045: Support technician scope
// Calling quotation, complete, bill, confirm-cash -> 403 LEAD_ONLY for all 4
// ============================================================================
test('TC-SEC-045: Support technician receives 403 LEAD_ONLY on quotation, complete, bill, and confirm-cash', async () => {
  const SUPPORT_TOKEN = 'sp'.repeat(32);
  const sessionService = {
    async authenticate(token) {
      if (token === SUPPORT_TOKEN) {
        return { user_id: '60', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned'] };
      }
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
  };

  const reqObj = {
    request_id: '9', request_code: 'REQ-9', request_status: 'IN_PROGRESS', preferred_payment_method: 'CASH',
    items: [{ request_service_id: '1', service_id: '1', service_name_snapshot: 'Sua tu lanh', selected_price: '300000' }],
    quotations: [],
  };
  const visitObj = { visit_id: '5', request_id: '9', visit_number: '1', visit_status: 'IN_PROGRESS', request: reqObj, diagnoses: [], material_usages: [] };
  const supportJob = { assignment_id: '4', visit_id: '5', request_id: '9', technician_id: '60', assignment_role: 'SUPPORT', assignment_status: 'ACTIVE', visit: visitObj };

  const technicianJobsService = createTechnicianJobsService({
    transaction: async (w) => w({}),
    repository: () => ({
      async findJob(id) { return String(id) === '4' ? supportJob : null; },
    }),
    notifier: noopNotifier,
    dispatch: noopDispatch,
  });

  const billingService = createBillingService({
    transaction: async (w) => w({}),
    repository: () => ({
      async findAssignmentRequest(id) { return String(id) === '4' ? supportJob : null; },
    }),
    notifier: noopNotifier,
    formulas: { tierPartDiscount: () => 0, lateDiscount: () => 0, amountDue: () => 300000, pointsForCompletedOrder: () => 30 },
  });

  const server = createApp({ sessionService, technicianJobsService, billingService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/technician/jobs/4`;
  const headers = { Authorization: `Bearer ${SUPPORT_TOKEN}`, 'Content-Type': 'application/json' };

  try {
    // 1. quotation -> 403 LEAD_ONLY
    const qRes = await fetch(`${base}/quotation`, {
      method: 'POST', headers,
      body: JSON.stringify({ items: [{ item_type: 'LABOR', description_snapshot: 'Sua mach', quantity: 1, unit_price: 200000 }] }),
    });
    assert.equal(qRes.status, 403);
    assert.equal((await qRes.json()).code, 'LEAD_ONLY');

    // 2. complete -> 403 LEAD_ONLY
    const cRes = await fetch(`${base}/complete`, {
      method: 'PATCH', headers,
      body: JSON.stringify({ work_performed: 'Da thay tu dien lanh xong xuoi' }),
    });
    assert.equal(cRes.status, 403);
    assert.equal((await cRes.json()).code, 'LEAD_ONLY');

    // 3. bill -> 403 LEAD_ONLY
    const bRes = await fetch(`${base}/bill`, { method: 'GET', headers: { Authorization: `Bearer ${SUPPORT_TOKEN}` } });
    assert.equal(bRes.status, 403);
    assert.equal((await bRes.json()).code, 'LEAD_ONLY');

    // 4. confirm-cash -> 403 LEAD_ONLY
    const cashRes = await fetch(`${base}/payments/confirm-cash`, { method: 'POST', headers, body: '{}' });
    assert.equal(cashRes.status, 403);
    assert.equal((await cashRes.json()).code, 'LEAD_ONLY');
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-SEC-046: Permission revocation is immediate
// Office staff with request.manage -> Admin removes request.manage in matrix
// -> Redis cache invalidated inside write tx -> same access token gets 403
// ============================================================================
test('TC-SEC-046: Revoking request.manage from OFFICE_STAFF invalidates Redis cache and blocks same token immediately (403)', async () => {
  const redisMap = new Map();
  const fakeRedis = {
    async get(k) { return redisMap.has(k) ? redisMap.get(k) : null; },
    async set(k, v) { redisMap.set(k, v); },
    async del(k) { redisMap.delete(k); },
  };

  // Simulated DB permission matrix for OFFICE_STAFF (role_id = 4)
  let officePermissionIds = ['10', '11']; // 10 = request.read.all, 11 = request.manage
  const permCatalog = new Map([
    ['10', { permission_id: '10', code: 'request.read.all' }],
    ['11', { permission_id: '11', code: 'request.manage' }],
  ]);

  const roleRepo = {
    async findPermissionCodesByRoleCode(code) {
      if (code === 'OFFICE_STAFF') return officePermissionIds.map((id) => permCatalog.get(id).code);
      return [];
    },
    async findRoleById(id) {
      if (String(id) !== '4') return null;
      return {
        role_id: '4', role_code: 'OFFICE_STAFF', role_name: 'Office Staff', userCount: 1,
        permissions: officePermissionIds.map((pid) => permCatalog.get(pid)),
      };
    },
    async findExistingPermissionIds(ids) { return ids.filter((id) => permCatalog.has(String(id))).map(String); },
    async findPermissionCodesByIds(ids) { return ids.map((id) => permCatalog.get(String(id))?.code).filter(Boolean); },
    async replacePermissions(_roleId, ids) {
      const prev = new Set(officePermissionIds);
      const next = new Set(ids.map(String));
      officePermissionIds = [...next];
      return {
        added: [...next].filter((x) => !prev.has(x)).length,
        removed: [...prev].filter((x) => !next.has(x)).length,
      };
    },
  };

  const accessControl = createAccessControl({
    client: fakeRedis,
    connect: async () => {},
    repository: () => roleRepo,
    namespace: 'sec046:',
  });
  const roleService = createRoleService({
    permissionRepository: () => roleRepo,
    roleRepository: () => roleRepo,
    transaction: async (w) => w({}),
    accessControl,
    notifier: noopNotifier,
  });

  const STAFF_TOKEN = 'st'.repeat(32);
  const sessionService = {
    async authenticate(token) {
      if (token === STAFF_TOKEN) return { user_id: '31', username: 'staff01', role: { role_code: 'OFFICE_STAFF' } };
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
    permissionsFor(account) {
      return accessControl.forRole(account.role.role_code);
    },
  };

  const dispatchService = {
    async listCandidates() { return { candidates: [] }; },
  };

  const server = createApp({ sessionService, dispatchService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { Authorization: `Bearer ${STAFF_TOKEN}` };

  try {
    // 1. Before revocation: GET /office/requests/9/candidates (requires request.manage) -> 200 OK & caches permissions in Redis
    const before = await fetch(`${base}/office/requests/9/candidates`, { method: 'GET', headers });
    assert.equal(before.status, 200);
    assert.ok(redisMap.has('sec046:rbac:role:OFFICE_STAFF:permissions'), 'Permissions must be cached in Redis');

    // 2. Admin revokes request.manage (keeping only request.read.all = '10')
    await roleService.setPermissions(
      { userId: '1', roleCode: 'ADMIN', permissions: new Set(['role.permission.manage']) },
      '4',
      { permission_ids: ['10'] },
    );
    assert.equal(redisMap.has('sec046:rbac:role:OFFICE_STAFF:permissions'), false, 'Redis cache must be invalidated');

    // 3. Office staff reuses the EXACT SAME access token -> immediately 403 FORBIDDEN
    const after = await fetch(`${base}/office/requests/9/candidates`, { method: 'GET', headers });
    assert.equal(after.status, 403);
    assert.equal((await after.json()).code, 'FORBIDDEN');
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-SEC-052: Upload type checked from magic bytes
// Assigned active technician uploads HTML, SVG, PHP renamed to .jpg -> 415
// ============================================================================
test('TC-SEC-052: Disguised HTML, SVG, and PHP files renamed to .jpg are rejected with 415 UNSUPPORTED_FILE_TYPE', async () => {
  const TECH_TOKEN = 't1'.repeat(32);
  const sessionService = {
    async authenticate(token) {
      if (token === TECH_TOKEN) return { user_id: '30', role: { role_code: 'TECHNICIAN' }, permissions: ['visit.update.assigned', 'attachment.upload'] };
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
  };

  const storedFiles = [];
  const dbRows = [];
  const uploadsService = createUploadsService({
    transaction: async (w) => w({}),
    repository: () => ({
      async findTechnicianAssignment(id, techId) {
        return String(id) === '500' && String(techId) === '30'
          ? { assignment_id: '500', visit_id: '100', technician_id: '30', assignment_status: 'ACTIVE' }
          : null;
      },
      async countAttachments() { return dbRows.length; },
      async lockOwner() {},
      async insertAttachment(row) { dbRows.push(row); return row; },
    }),
    storage: {
      async saveImage(buf, folder) { storedFiles.push({ buf, folder }); return { storage_key: 'bad', mime_type: 'image/webp', file_size: buf.length }; },
      async remove() {},
    },
  });

  const server = createApp({ sessionService, uploadsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/uploads`;

  const disguisedPayloads = [
    { name: 'evil.jpg', content: '<!DOCTYPE html><html><body><script>alert(1)</script></body></html>' },
    { name: 'vector.jpg', content: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>' },
    { name: 'shell.jpg', content: '<?php system($_GET["cmd"]); ?>' },
  ];

  try {
    for (const item of disguisedPayloads) {
      const form = new FormData();
      form.append('job_id', '500');
      form.append('evidence_type', 'BEFORE_REPAIR');
      form.append('file', new Blob([Buffer.from(item.content)], { type: 'image/jpeg' }), item.name);
      const res = await fetch(base, { method: 'POST', headers: { Authorization: `Bearer ${TECH_TOKEN}` }, body: form });
      assert.equal(res.status, 415, `${item.name} must be rejected with 415`);
      assert.equal((await res.json()).code, 'UNSUPPORTED_FILE_TYPE');
    }
    assert.equal(storedFiles.length, 0, 'Nothing written to image storage');
    assert.equal(dbRows.length, 0, 'No attachment records inserted');
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-SEC-053: Evidence photos are private
// Unsigned URL, expired signed URL, tampered signature -> refused (404);
// only fresh HMAC-signed URL (15-min TTL) returns 200 WebP bytes
// ============================================================================
test('TC-SEC-053: Evidence photos refuse unsigned, expired, and tampered URLs; allow fresh signed URL only', async () => {
  const mediaDir = await mkdtemp(path.join(tmpdir(), 'hrmss-sec053-'));
  const TECH_TOKEN = 't1'.repeat(32);
  const sessionService = {
    async authenticate(token) {
      if (token === TECH_TOKEN) return { user_id: '30', role: { role_code: 'TECHNICIAN' }, permissions: ['visit.update.assigned', 'attachment.upload'] };
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
  };

  const rows = [];
  const uploadsService = createUploadsService({
    transaction: async (w) => w({}),
    repository: () => ({
      async findTechnicianAssignment() { return { assignment_id: '500', visit_id: '100', technician_id: '30', assignment_status: 'ACTIVE' }; },
      async countAttachments() { return rows.length; },
      async lockOwner() {},
      async insertAttachment(f) { const r = { attachment_id: '1', uploaded_at: new Date(), ...f }; rows.push(r); return r; },
    }),
    storage: createImageStorage({ rootDir: mediaDir }),
  });

  const server = createApp({ sessionService, uploadsService, mediaDir }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  try {
    const validPng = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 20, g: 120, b: 220 } } }).png().toBuffer();
    const form = new FormData();
    form.append('job_id', '500');
    form.append('evidence_type', 'AFTER_REPAIR');
    form.append('file', new Blob([validPng], { type: 'image/png' }), 'evidence.png');
    const upRes = await fetch(`${origin}/api/v1/uploads`, {
      method: 'POST', headers: { Authorization: `Bearer ${TECH_TOKEN}` }, body: form,
    });
    assert.equal(upRes.status, 201);
    const signedUrl = new URL((await upRes.json()).data.attachment.image_url, origin);
    assert.ok(signedUrl.pathname.startsWith(`${ATTACHMENT_MEDIA_PATH}/attachments/visits/100/`));

    const key = rows[0].storage_reference;

    // 1. Anonymous unsigned URL -> refused (404)
    const unsignedRes = await fetch(`${origin}${ATTACHMENT_MEDIA_PATH}/${key}`);
    assert.equal(unsignedRes.status, 404);

    // 2. Expired signed URL (valid HMAC computed for past timestamp) -> refused (404)
    const expiredTs = String(Math.floor(Date.now() / 1000) - 60);
    const expiredSig = createHmac('sha256', env.JWT_SECRET).update(`attachment-media:${expiredTs}:${key}`).digest('base64url');
    const expiredRes = await fetch(`${origin}${ATTACHMENT_MEDIA_PATH}/${key}?expires=${expiredTs}&sig=${expiredSig}`);
    assert.equal(expiredRes.status, 404);

    // 3. Tampered signature -> refused (404)
    const tamperedUrl = new URL(signedUrl);
    tamperedUrl.searchParams.set('sig', 'A'.repeat(43));
    const tamperedRes = await fetch(tamperedUrl);
    assert.equal(tamperedRes.status, 404);

    // 4. Fresh signed URL (15-min TTL) -> 200 OK with valid WebP bytes
    const freshRes = await fetch(signedUrl);
    assert.equal(freshRes.status, 200);
    const body = Buffer.from(await freshRes.arrayBuffer());
    assert.equal(body.toString('ascii', 0, 4), 'RIFF');
    assert.equal(body.toString('ascii', 8, 12), 'WEBP');
  } finally {
    server.close();
    await rm(mediaDir, { recursive: true, force: true });
  }
});

// ============================================================================
// TC-SEC-055: Stored XSS in free text (booking note, diagnosis, review)
// Payloads <script>alert(1)</script> and <img src=x onerror=alert(1)> sanitized
// ============================================================================
test('TC-SEC-055: Booking note, diagnosis, and review sanitize stored XSS payloads via sanitizeRichText', async () => {
  const TOKENS = { CUST: 'c1'.repeat(32), TECH: 't1'.repeat(32) };
  const accounts = {
    [TOKENS.CUST]: { user_id: '10', role: { role_code: 'CUSTOMER' }, permissions: ['request.create.own', 'request.read.own'] },
    [TOKENS.TECH]: { user_id: '54', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned'] },
  };
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    },
  };

  const saved = { booking: null, diagnosis: null, review: null };
  const custRepo = {
    async findOrCreateCustomer() { return { customer_id: '1', user_id: '10', customer_name: 'Khach 1', phone: '0901234567' }; },
    async findCustomerByUserId() { return { customer_id: '1', user_id: '10', customer_name: 'Khach 1', phone: '0901234567' }; },
    async findAddressById() { return { address_id: '101', customer_id: '1', address_text: '10 Cau Giay', contact_name: 'Khach 1', contact_phone: '0901234567' }; },
    async findProfileContact() { return { full_name: 'Khach 1', phone: '0901234567' }; },
    async setProfilePhoneIfEmpty() { return 0; },
    async setCustomerPhoneIfEmpty() { return 0; },
    async findActiveServicesByIds() { return [{ service_id: '1', category_id: '1', service_name: 'Sua dieu hoa', base_price: '200000', is_active: true }]; },
    async insertServiceRequest({ request, items }) { saved.booking = { request_id: '1', ...request, items }; return '1'; },
    async findRequestById(id) {
      if (String(id) === '1') return saved.booking;
      if (String(id) === '2') return { request_id: '2', customer_id: '1', request_status: 'COMPLETED', review: null };
      return null;
    },
    async findReviewByRequestId() { return null; },
    async insertReview(r) { saved.review = r; return { review_id: '1', ...r, created_at: new Date().toISOString() }; },
    async findLatestTechnicianId() { return '54'; },
  };
  const customerRequestsService = createCustomerRequestsService({
    dispatch: noopDispatch,
    transaction: async (w) => w({}),
    repository: () => custRepo,
    notifier: noopNotifier,
    billing: () => ({ async bookingPricing() { return { amounts: null, voucher: null, pricing_pending: true }; }, async consumeWalletVoucher() {}, async releaseWalletVoucher() { return false; } }),
  });

  const visit = { visit_id: '5', request_id: '9', visit_status: 'IN_PROGRESS', diagnoses: [], request: { request_id: '9', request_code: 'REQ-9', request_status: 'IN_PROGRESS', quotations: [] } };
  const techRepo = {
    async findJob() { return { assignment_id: '3', visit_id: '5', technician_id: '54', assignment_role: 'LEAD', assignment_status: 'ACTIVE', visit }; },
    async insertDiagnosis(d) { saved.diagnosis = d; visit.diagnoses.push({ diagnosis_id: '1', ...d }); },
    async changeRequestStatus() {},
  };
  const technicianJobsService = createTechnicianJobsService({
    transaction: async (w) => w({}),
    repository: () => techRepo,
    notifier: noopNotifier,
    dispatch: noopDispatch,
  });

  const server = createApp({ sessionService, customerRequestsService, technicianJobsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const xssPayload = '<script>alert(1)</script><img src=x onerror=alert(1)>May lanh keu to';

  try {
    // 1. Booking note
    const ymd = addDaysYmd(vnYmd(), 2);
    const bRes = await fetch(`${base}/customer/requests`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKENS.CUST}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_address_id: '101',
        preferred_time: `${ymd}T09:00:00+07:00`,
        preferred_time_end: `${ymd}T11:00:00+07:00`,
        problem_description: xssPayload,
        items: [{ service_id: '1', quantity: 1 }],
      }),
    });
    assert.equal(bRes.status, 201);
    assert.doesNotMatch(saved.booking.problem_description, /<script|onerror=/i);
    assert.match(saved.booking.problem_description, /May lanh keu to/);

    // 2. Technician diagnosis
    const dRes = await fetch(`${base}/technician/jobs/3/diagnosis`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKENS.TECH}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symptoms: xssPayload,
        findings: xssPayload,
        repair_recommendation: xssPayload,
        needs_quotation: false,
      }),
    });
    assert.equal(dRes.status, 201);
    for (const field of [saved.diagnosis.symptoms, saved.diagnosis.findings, saved.diagnosis.recommendation]) {
      assert.doesNotMatch(field, /<script|onerror=/i);
      assert.match(field, /May lanh keu to/);
    }

    // 3. Customer review
    const rRes = await fetch(`${base}/customer/requests/2/review`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKENS.CUST}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rating: 5, review_text: xssPayload }),
    });
    assert.equal(rRes.status, 201);
    assert.doesNotMatch(saved.review.reviewText, /<script|onerror=/i);
    assert.match(saved.review.reviewText, /May lanh keu to/);
  } finally {
    server.close();
  }
});

// ============================================================================
// TC-SEC-003: Anti-DoS 3-tier login brute-force protection (LOGIN_LIMITS)
// Single attacker IP sending 10 wrong passwords for ADMIN gets 429
// LOGIN_RATE_LIMIT on the 11th attempt, while legitimate ADMIN from another IP
// still logs in with 200 LOGIN_SUCCESS (preventing Account Lockout DoS).
// ============================================================================
test('TC-SEC-003: 3-tier login rate limit blocks attacker IP after 10 failures without locking out ADMIN from another IP', async () => {
  const { LOGIN_LIMITS } = await import('../src/modules/auth/session.repository.js');
  assert.equal(LOGIN_LIMITS.ip, 20);
  assert.equal(LOGIN_LIMITS.identifierIp, 10);
  assert.equal(LOGIN_LIMITS.identifier, 100);

  const passwordHash = await hashPassword('AdminCorrect#2026!');
  const adminAccount = {
    user_id: '1',
    username: 'admin_anti_dos',
    email: 'admin_anti_dos@example.test',
    account_status: 'ACTIVE',
    password_hash: passwordHash,
    role_id: '1',
    role_code: 'ADMIN',
    role_name: 'Admin',
  };
  const ipCounts = new Map();
  const pairCounts = new Map();
  const idCounts = new Map();
  const sessionStore = new Map();

  const sessionService = createSessionService({
    users: {
      async findCredentialsByIdentifier(identifier) {
        return identifier === adminAccount.username ? { ...adminAccount } : null;
      },
      async updateLastLogin() {},
    },
    permissions: { async findPermissionsByUserId() { return ['account.read']; } },
    accessControl: { async forRole() { return ['account.read']; } },
    sessions: {
      async allowLogin(ipHash, idHash) {
        const pairKey = `${idHash}:${ipHash}`;
        const nextIp = (ipCounts.get(ipHash) ?? 0) + 1;
        const nextPair = (pairCounts.get(pairKey) ?? 0) + 1;
        const nextId = (idCounts.get(idHash) ?? 0) + 1;
        if (nextIp > LOGIN_LIMITS.ip || nextPair > LOGIN_LIMITS.identifierIp || nextId > LOGIN_LIMITS.identifier) {
          return false;
        }
        ipCounts.set(ipHash, nextIp);
        pairCounts.set(pairKey, nextPair);
        idCounts.set(idHash, nextId);
        return true;
      },
      async releaseLoginAttempt(ipHash, idHash) {
        const pairKey = `${idHash}:${ipHash}`;
        ipCounts.set(ipHash, Math.max(0, (ipCounts.get(ipHash) ?? 0) - 1));
        pairCounts.set(pairKey, Math.max(0, (pairCounts.get(pairKey) ?? 0) - 1));
        idCounts.set(idHash, Math.max(0, (idCounts.get(idHash) ?? 0) - 1));
      },
      async create({ accessHash, userId }) { sessionStore.set(accessHash, String(userId)); },
      async find(hash) { return sessionStore.get(hash) ?? null; },
    },
  });

  const server = createApp({ sessionService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const loginUrl = `http://127.0.0.1:${server.address().port}/api/v1/auth/login`;
  const postLogin = async (pw, ip) => {
    const r = await fetch(loginUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      body: JSON.stringify({ identifier: 'admin_anti_dos', password: pw }),
    });
    return { status: r.status, body: await r.json() };
  };

  try {
    // 1. Attacker IP sends 10 wrong passwords -> 401 UNAUTHENTICATED each
    for (let i = 1; i <= LOGIN_LIMITS.identifierIp; i += 1) {
      const res = await postLogin(`WrongPass#${i}`, '203.0.113.10');
      assert.equal(res.status, 401, `Attempt #${i} expected 401`);
      assert.equal(res.body.code, 'UNAUTHENTICATED');
    }

    // 2. 11th attempt from the same attacker IP is rate-limited (429 LOGIN_RATE_LIMIT)
    const blocked = await postLogin('WrongPass#11', '203.0.113.10');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, 'LOGIN_RATE_LIMIT');

    // 3. Real ADMIN logging in from their own IP still succeeds (no Account Lockout DoS!)
    const adminOk = await postLogin('AdminCorrect#2026!', '198.51.100.5');
    assert.equal(adminOk.status, 200);
    assert.equal(adminOk.body.code, 'LOGIN_SUCCESS');
  } finally {
    server.close();
  }
});
