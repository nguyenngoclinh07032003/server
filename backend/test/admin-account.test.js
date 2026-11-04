import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import pg from 'pg';
import { createClient } from 'redis';
import { TestDatabase } from '../testing/database.js';
import { createApp } from '../src/app.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createAdminAccountService } from '../src/modules/admin-accounts/admin-account.service.js';
import { createUserRepository } from '../src/modules/users/user.repository.js';
import { createPermissionRepository } from '../src/modules/roles/permission.repository.js';
import { createSessionRepository } from '../src/modules/auth/session.repository.js';
import { hashPassword } from '../src/shared/utils/password.js';
import { env } from '../src/config/env.js';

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
    try { await initializer.query(await fs.readFile(new URL('../../database/hrmss.sql', import.meta.url), 'utf8')); }
    finally { await initializer.end(); }
    await db.connect();
    await client.connect();
    const users = createUserRepository(db);
    const sessionService = createSessionService({ users, permissions: createPermissionRepository(db),
      sessions: createSessionRepository({ client, connect: async () => {}, namespace }) });
    const transaction = work => db.sequelize.transaction(work);
    const service = createAdminAccountService({ transaction,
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
    server = createApp({ sessionService, adminAccountService: service }).listen(0, '127.0.0.1');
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
    const ownerToken = await login(owner), customerToken = await login(customer);
    await t.test('ADMIN only, danh sách/lọc/phân trang và chi tiết có address', async () => {
      assert.equal((await request('/admin/accounts')).status, 401);
      for (const path of ['/admin/accounts', '/settings/roles', '/admin/accounts/' + owner.id]) {
        assert.equal((await request(path, { token: customerToken })).status, 403);
      }
      const list = await request('/admin/accounts?role=CUSTOMER&search=customer_test&limit=1&page=1', { token: ownerToken });
      assert.equal(list.status, 200); assert.equal(list.result.data.pagination.total, 1);
      assert.equal(list.result.data.items[0].user_id, customer.id);
      const empty = await request('/admin/accounts?search=customer_test&page=99&limit=1', { token: ownerToken });
      assert.equal(empty.result.data.pagination.total, 1); assert.deepEqual(empty.result.data.items, []);
      const roles = await request('/settings/roles', { token: ownerToken });
      assert.equal(roles.result.data.roles.length, 5);
      const detail = await request('/admin/accounts/' + customer.id, { token: ownerToken });
      assert.equal(detail.result.data.profile.address, 'Hà Nội, Việt Nam');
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
      assert.equal((await status(owner.id, 'LOCKED')).result.code, 'LAST_ADMIN_PROTECTED');
      assert.equal((await status(customer.id, 'LOCKED')).status, 200);
      assert.equal((await request('/auth/profile', { token: customerToken })).status, 401);
      assert.equal((await request('/auth/login', { method: 'POST', body: { identifier: customer.username, password } })).status, 401);
      assert.equal((await status(customer.id, 'ACTIVE')).status, 200);
      assert.equal((await request('/auth/profile', { token: customerToken })).status, 401);
      await login(customer);
    });
    await t.test('hai yêu cầu đồng thời vẫn giữ một ADMIN ACTIVE', async () => {
      const second = await account('admin_second', 'ADMIN');
      const secondToken = await login(second);
      const results = await Promise.all([[owner, ownerToken], [second, secondToken]].map(([user, token]) =>
        request('/admin/accounts/' + user.id + '/status', { method: 'PATCH', token, body: { status: 'INACTIVE' } })));
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      assert.equal(await users.countActiveAdmins(), 1);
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
