import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import pg from 'pg';
import { createClient } from 'redis';
import { TestDatabase } from '../testing/database.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { createApp } from '../src/app.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createAdminAccountService } from '../src/modules/admin-accounts/admin-account.service.js';
import { createUserRepository } from '../src/modules/users/user.repository.js';
import { createPermissionRepository } from '../src/modules/roles/permission.repository.js';
import { createSessionRepository } from '../src/modules/auth/session.repository.js';
import { hashPassword } from '../src/shared/utils/password.js';
import { env } from '../src/config/env.js';
import { createServiceCategoryService } from '../src/modules/service-categories/service-category.service.js';
import { createServiceCategoryRepository } from '../src/modules/service-categories/service-category.repository.js';
import { createTechnicianSpecialtyService } from '../src/modules/technician-specialties/technician-specialty.service.js';
import { createTechnicianSpecialtyRepository } from '../src/modules/technician-specialties/technician-specialty.repository.js';
import { createAccountScope } from '../src/modules/roles/account-scope.js';
import { defaultPermissionsForRole } from '../src/shared/constants/permissions.js';
// Phạm vi theo ma trận quyền mặc định (giống dữ liệu migration seed), không chạm Redis thật.
const accountScope = createAccountScope({ permissionsForRole: async (code) => defaultPermissionsForRole(code) });

// DB/namespace riêng để test trạng thái ADMIN không ảnh hưởng fixture của các bài khác.
test('Admin APIs với Sequelize, phân quyền, thu hồi phiên và bảo vệ ADMIN cuối', {
  skip: !process.env.PG_TEST_DATABASE_URL || process.env.REDIS_SESSION_TEST !== '1',
}, async t => {
  const name = 'hrmss_admin_test_' + randomBytes(8).toString('hex');
  const admin = new pg.Client({ connectionString: process.env.PG_TEST_DATABASE_URL });
  const url = new URL(process.env.PG_TEST_DATABASE_URL); url.pathname = '/' + name;
  const db = new TestDatabase({ connectionString: url.href });
  const client = createClient({ url: env.REDIS_URL, socket: { reconnectStrategy: false } });
  client.on('error', () => {});
  const namespace = name + ':';
  let server, created = false;
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`); created = true;
    const initializer = new pg.Client({ connectionString: url.href });
    await initializer.connect();
    try {
      for (const file of ['schema.sql', 'seed.sql'])
        await initializer.query(await fs.readFile(new URL('../../database/' + file, import.meta.url), 'utf8'));
    }
    finally { await initializer.end(); }
    await db.connect();
    await client.connect();
    const users = createUserRepository(db);
    const sessionService = createSessionService({ users, permissions: createPermissionRepository(db),
      sessions: createSessionRepository({ client, connect: async () => {}, namespace }) });
    const transaction = work => db.sequelize.transaction(work);
    const service = createAdminAccountService({ transaction, accountScope,
      repository: context => createUserRepository(context ?? db),
      permissionRepository: context => createPermissionRepository(context ?? db) });
    const password = 'AdminTest-' + randomBytes(8).toString('hex');
    const passwordHash = await hashPassword(password);
    async function account(username, role) {
      const id = await users.insertAccount({ username, email: username + '@example.test', passwordHash, roleCode: role });
      await users.insertProfile({ userId: id, full_name: username, phone: '0900000001', address: 'Hà Nội, Việt Nam' });
      return { id, username };
    }
    const owner = await account('admin_owner', 'ADMIN');
    const customer = await account('customer_test', 'CUSTOMER');
    const serviceCategoryService = createServiceCategoryService({ transaction,
      repository: context => createServiceCategoryRepository(context ?? db) });
    const technicianSpecialtyService = createTechnicianSpecialtyService({ transaction,
      repository: context => createTechnicianSpecialtyRepository(context ?? db) });
    server = createApp({ sessionService, adminAccountService: service, serviceCategoryService,
      technicianSpecialtyService }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    async function request(path, { method = 'GET', token, body } = {}) {
      const response = await fetch(base + path, { method, headers: {
        'Content-Type': 'application/json', Origin: env.CORS_ORIGIN[0],
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json();
      assert.equal(result.success, response.ok);
      assert.ok(!JSON.stringify(result).includes('password_hash'));
      return { status: response.status, result };
    }
    async function login(user) {
      const response = await request('/auth/login', { method: 'POST', body: { identifier: user.username, password } });
      assert.equal(response.status, 200);
      assert.equal(response.result.data.token_type, undefined);
      assert.equal(response.result.data.profile, undefined);
      return response.result.data.access_token;
    }
    let ownerToken = await login(owner);
    let customerToken = await login(customer);
    await t.test('ADMIN only, danh sách/lọc/phân trang và chi tiết có address', async () => {
      assert.equal((await request('/admin/accounts')).status, 401);
      for (const path of ['/admin/accounts', '/settings/roles', '/admin/accounts/' + owner.id]) {
        assert.equal((await request(path, { token: customerToken })).status, 403);
      }
      const list = await request('/admin/accounts?role=CUSTOMER&search=customer_test&limit=1&page=1', { token: ownerToken });
      assert.equal(list.status, 200); assert.equal(list.result.data.pagination.total, 1);
      assert.equal(list.result.data.items[0].user_id, customer.id);
      // Danh sách chỉ có tên/SĐT từ hồ sơ; customer đã đăng nhập nên có last_login_at.
      assert.deepEqual(Object.keys(list.result.data.items[0]).sort(), ['account_status', 'created_at', 'email',
        'full_name', 'last_login_at', 'phone', 'role', 'updated_at', 'user_id', 'username']);
      assert.ok(list.result.data.items[0].last_login_at);
      const empty = await request('/admin/accounts?search=customer_test&page=99&limit=1', { token: ownerToken });
      assert.equal(empty.result.data.pagination.total, 1); assert.deepEqual(empty.result.data.items, []);
      const roles = await request('/settings/roles', { token: ownerToken });
      assert.equal(roles.result.data.roles.length, 5);
      const detail = await request('/admin/accounts/' + customer.id, { token: ownerToken });
      assert.equal(detail.result.data.profile.address, 'Hà Nội, Việt Nam');
      assert.ok(detail.result.data.account.last_login_at);
      assert.ok(Array.isArray(detail.result.data.permissions));
      assert.equal((await request('/admin/accounts/99999999', { token: ownerToken })).status, 404);
      assert.equal((await request('/admin/accounts?limit=101', { token: ownerToken })).status, 400);
    });
    await t.test('khóa/mở thu hồi phiên cũ và bảo vệ ADMIN cuối', async () => {
      const status = (id, value, token = ownerToken) => request('/admin/accounts/' + id + '/status', {
        method: 'PATCH', token, body: { status: value },
      });
      assert.equal((await status(customer.id, 'LOCKED', customerToken)).status, 403);
      assert.equal((await status(customer.id, 'INVALID')).status, 400);
      assert.equal((await status(owner.id, 'LOCKED')).result.code, 'CANNOT_LOCK_SELF');
      assert.equal((await status(customer.id, 'LOCKED')).status, 200);
      assert.equal((await request('/auth/profile', { token: customerToken })).status, 401);
      const lockedLogin = await request('/auth/login', { method: 'POST', body: { identifier: customer.username, password } });
      assert.equal(lockedLogin.status, 403);
      assert.equal(lockedLogin.result.code, 'ACCOUNT_LOCKED');
      assert.equal((await status(customer.id, 'ACTIVE')).status, 200);
      assert.equal((await request('/auth/profile', { token: customerToken })).status, 401);
      // Phiên cũ đã bị thu hồi khi khóa; các subtest sau cần token CUSTOMER còn hiệu lực.
      customerToken = await login(customer);
    });
    await t.test('hai yêu cầu đồng thời vẫn giữ một ADMIN ACTIVE', async () => {
      const second = await account('admin_second', 'ADMIN');
      const secondToken = await login(second);
      // Hai ADMIN khóa chéo nhau cùng lúc: khóa role ADMIN tuần tự hóa, yêu cầu sau thấy người thao tác đã bị khóa.
      const results = await Promise.all([[owner, secondToken], [second, ownerToken]].map(([user, token]) =>
        request('/admin/accounts/' + user.id + '/status', { method: 'PATCH', token, body: { status: 'INACTIVE' } })));
      assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
      assert.equal(await users.countActiveAdmins(), 1);
      // Khôi phục owner cho các bài sau nếu owner là người bị khóa.
      if (results[0].status === 200) {
        const reactivated = await request('/admin/accounts/' + owner.id + '/status',
          { method: 'PATCH', token: secondToken, body: { status: 'ACTIVE' } });
        assert.equal(reactivated.status, 200);
        ownerToken = await login(owner);
      }
    });
    await t.test('xóa cứng: chặn tự xóa, xóa hồ sơ theo CASCADE, thu hồi phiên', async () => {
      const remove = (id, token = ownerToken) => request('/admin/accounts/' + id, { method: 'DELETE', token });
      const target = await account('delete_target', 'TECHNICIAN');
      const targetToken = await login(target);
      assert.equal((await remove(target.id, customerToken)).status, 403);
      assert.equal((await remove(owner.id)).result.code, 'CANNOT_DELETE_SELF');
      const deleted = await remove(target.id);
      assert.equal(deleted.status, 200); assert.equal(deleted.result.code, 'ACCOUNT_DELETED');
      assert.equal(await users.findAccountById(target.id), null);
      assert.equal(await users.findProfileByUserId(target.id), null);
      assert.equal((await request('/auth/profile', { token: targetToken })).status, 401);
      assert.equal((await remove(target.id)).status, 404);
      // technician_specialty là cấu hình (schema.sql: ON DELETE CASCADE) → xóa thợ thì chuyên môn xóa theo.
      const busy = await account('delete_busy', 'TECHNICIAN');
      const [{ category_id: categoryId }] = (await db.sequelize.query(
        "INSERT INTO hrmss.service_category(category_name) VALUES ('Danh mục test xóa') RETURNING category_id"))[0];
      await db.sequelize.query('INSERT INTO hrmss.technician_specialty(technician_id, category_id, maintained_by) VALUES ($1, $2, $3)',
        { bind: [busy.id, categoryId, owner.id] });
      assert.equal((await remove(busy.id)).result.code, 'ACCOUNT_DELETED');
      assert.equal(await users.findAccountById(busy.id), null);
      const [left] = await db.sequelize.query('SELECT count(*)::int AS n FROM hrmss.technician_specialty WHERE technician_id = $1',
        { bind: [busy.id] });
      assert.equal(left[0].n, 0);
    });
    await t.test('danh mục + chuyên môn thợ trên DB thật: tạo, gán, giữ liên kết khi tắt danh mục, gỡ rồi xóa thợ', async () => {
      const created = await request('/management/service-categories', { method: 'POST', token: ownerToken,
        body: { category_name: 'Danh mục chuyên môn test', description: 'Mô tả' } });
      assert.equal(created.status, 201);
      const categoryId = created.result.data.category.category_id;
      assert.equal((await request('/management/service-categories', { method: 'POST', token: ownerToken,
        body: { category_name: 'DANH MỤC CHUYÊN MÔN TEST' } })).status, 409);
      const listed = await request('/management/service-categories?search=chuyên môn test', { token: ownerToken });
      assert.equal(listed.result.data.items[0].category_id, categoryId);

      const technician = await account('specialty_tech', 'TECHNICIAN');
      const path = '/admin/technicians/' + technician.id + '/specialties';
      const put = await request(path, { method: 'PUT', token: ownerToken, body: { category_ids: [String(categoryId)] } });
      assert.equal(put.status, 200);
      assert.equal(put.result.data.specialties[0].maintained_by, Number(owner.id));
      // Tắt danh mục: liên kết cũ vẫn giữ, nhưng không gán mới được.
      assert.equal((await request('/management/service-categories/' + categoryId + '/status', { method: 'PATCH',
        token: ownerToken, body: { is_active: false } })).status, 200);
      const kept = await request(path, { token: ownerToken });
      assert.deepEqual(kept.result.data.specialties.map(s => [s.category_id, s.category_is_active]), [[categoryId, false]]);
      const other = await account('specialty_tech_2', 'TECHNICIAN');
      assert.equal((await request('/admin/technicians/' + other.id + '/specialties', { method: 'PUT', token: ownerToken,
        body: { category_ids: [String(categoryId)] } })).result.code, 'CATEGORY_INACTIVE');
      // Gỡ hết chuyên môn rồi xóa thợ (còn chuyên môn cũng xóa được: CASCADE).
      assert.deepEqual((await request(path, { method: 'PUT', token: ownerToken, body: { category_ids: [] } })).result.data.specialties, []);
      assert.equal((await request('/admin/accounts/' + technician.id, { method: 'DELETE', token: ownerToken })).status, 200);
    });
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (client.isOpen) {
      for await (const key of client.scanIterator({ MATCH: namespace + '*' })) await client.del(key);
      await client.quit();
    }
    await db.end();
    if (created) await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
});

test('Xóa cứng tài khoản: tự xóa, không tồn tại, bị tham chiếu và thu hồi phiên', async () => {
  const accounts = new Map([
    ['1', { user_id: '1', role_code: 'ADMIN', account_status: 'ACTIVE' }],
    ['2', { user_id: '2', role_code: 'TECHNICIAN', account_status: 'ACTIVE' }],
    ['3', { user_id: '3', role_code: 'TECHNICIAN', account_status: 'ACTIVE' }],
  ]);
  const calls = [];
  const repository = () => ({
    lockAdminRole: async () => calls.push('lock'),
    findAccountByIdForShare: async id => accounts.get(id) ?? null,
    deleteAccount: async id => {
      if (id === '3') throw Object.assign(new Error('fk'), { name: 'SequelizeForeignKeyConstraintError' });
      return accounts.delete(id) ? 1 : 0;
    },
  });
  const revoked = [];
  const sessionService = { logoutAll: async id => revoked.push(id) };
  const service = createAdminAccountService({ transaction: work => work({}), repository, accountScope, notifier: noopNotifier });

  await assert.rejects(service.deleteAccount('1', '1', sessionService), { status: 409, code: 'CANNOT_DELETE_SELF' });
  assert.deepEqual(calls, []);
  await assert.rejects(service.deleteAccount('2', '3', sessionService), { status: 403 });
  await assert.rejects(service.deleteAccount('1', 'abc', sessionService), { status: 400 });
  await assert.rejects(service.deleteAccount('1', '99', sessionService), { status: 404, code: 'ACCOUNT_NOT_FOUND' });
  await assert.rejects(service.deleteAccount('1', '3', sessionService), { status: 409, code: 'ACCOUNT_IN_USE' });
  assert.deepEqual(revoked, []);
  await service.deleteAccount('1', '2', sessionService);
  assert.equal(accounts.has('2'), false);
  assert.deepEqual(revoked, ['2']);
  assert.ok(calls.every(call => call === 'lock') && calls.length === 4);
});

test('MANAGER: chỉ xóa mềm (LOCKED/INACTIVE) role thấp hơn; xóa cứng và API khác chỉ ADMIN', async () => {
  const { createAdminAccountRoutes } = await import('../src/modules/admin-accounts/admin-account.routes.js');
  const { errorHandler, notFound } = await import('../src/shared/middlewares/error-handler.js');
  const express = (await import('express')).default;
  const accounts = new Map([
    ['1', { user_id: '1', role_code: 'ADMIN', account_status: 'ACTIVE' }],
    ['2', { user_id: '2', role_code: 'MANAGER', account_status: 'ACTIVE' }],
    ['3', { user_id: '3', role_code: 'MANAGER', account_status: 'ACTIVE' }],
    ['4', { user_id: '4', role_code: 'TECHNICIAN', account_status: 'ACTIVE' }],
    ['5', { user_id: '5', role_code: 'CUSTOMER', account_status: 'ACTIVE' }],
  ]);
  const repository = () => ({
    lockAdminRole: async () => {},
    findAccountByIdForShare: async id => accounts.get(id) ?? null,
    countActiveAdmins: async () => 1,
    updateAccountStatus: async (id, status) => { accounts.get(id).account_status = status; return accounts.get(id); },
    findProfileByUserId: async () => null,
    deleteAccount: async id => (accounts.delete(id) ? 1 : 0),
    findAccountById: async id => accounts.get(id) ?? null,
    listAccounts: async filter => { listedRoles.push(filter.role); return { items: [], total: 0 }; },
  });
  const listedRoles = [];
  const revoked = [];
  // Ma trận VPS 17/11/2026 không cấp user.update cho MANAGER; test luật phạm vi khi MANAGER ĐƯỢC cấp quyền này.
  const managerPermissions = async (code) => (code === 'MANAGER'
    ? [...defaultPermissionsForRole(code), 'user.update'] : defaultPermissionsForRole(code));
  const sessionService = {
    authenticate: async token => ({ user_id: token[0], role: { role_code: accounts.get(token[0]).role_code } }),
    permissionsFor: async account => managerPermissions(account.role.role_code),
    logoutAll: async id => revoked.push(id),
  };
  const service = createAdminAccountService({ transaction: work => work({}), repository, notifier: noopNotifier,
    accountScope: createAccountScope({ permissionsForRole: managerPermissions }),
    permissionRepository: () => ({ hasPermission: async (_id, code) => code === 'user.create',
      findPermissionsByUserId: async () => [] }) });
  const app = express(); app.use(express.json());
  app.use('/admin/accounts', createAdminAccountRoutes(service, sessionService));
  app.use(notFound); app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/admin/accounts`;
  const send = (method, path, body) => fetch(base + path, { method, body: body && JSON.stringify(body),
    headers: { Authorization: 'Bearer 2' + '0'.repeat(63), 'Content-Type': 'application/json' } })
    .then(async response => ({ status: response.status, body: await response.json() }));
  try {
    assert.equal((await send('PATCH', '/4/status', { status: 'LOCKED' })).status, 200);
    assert.equal((await send('PATCH', '/5/status', { status: 'INACTIVE' })).status, 200);
    assert.deepEqual(revoked, ['4', '5']);
    // Không mở khóa, không đụng ADMIN/MANAGER (kể cả chính mình).
    assert.equal((await send('PATCH', '/4/status', { status: 'ACTIVE' })).status, 403);
    for (const id of ['1', '3']) assert.equal((await send('PATCH', `/${id}/status`, { status: 'LOCKED' })).status, 403, id);
    assert.equal((await send('PATCH', '/2/status', { status: 'LOCKED' })).body.code, 'CANNOT_LOCK_SELF');
    assert.equal(accounts.get('3').account_status, 'ACTIVE');
    // Xóa cứng và các API quản trị khác vẫn chỉ ADMIN.
    assert.equal((await send('DELETE', '/4')).status, 403);
    assert.ok(accounts.has('4'));
    // Xem: MANAGER chỉ có customer.read nên danh sách bị ép về CUSTOMER, tài khoản không phải khách trả 404.
    assert.equal((await send('GET', '')).status, 200);
    assert.deepEqual(listedRoles, ['CUSTOMER']);
    assert.equal((await send('GET', '?role=TECHNICIAN')).status, 403);
    assert.equal((await send('GET', '/4')).status, 404);
    assert.equal((await send('GET', '/5')).status, 200);
    // Tạo nhân sự đã chuyển sang POST /users (phạm vi MANAGER kiểm tra ở users-regression.test.js).
    assert.equal((await send('POST', '', { username: 'x' })).status, 404);
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
});
