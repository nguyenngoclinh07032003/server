import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, createHash } from 'node:crypto';
import { TestDatabase } from '../testing/database.js';
import { createClient } from 'redis';
import { env } from '../src/config/env.js';
import { pool } from '../src/config/connections.js';
import { redis } from '../src/config/redis.js';
import { createApp } from '../src/app.js';
import { createAuthService } from '../src/modules/auth/auth.service.js';
import { createAdminAccountService } from '../src/modules/admin-accounts/admin-account.service.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createSessionRepository } from '../src/modules/auth/session.repository.js';
import { createUserRepository } from '../src/modules/users/user.repository.js';
import { createPermissionRepository } from '../src/modules/roles/permission.repository.js';
import { createAccessControl } from '../src/modules/roles/access-control.js';
import { createRoleRepository } from '../src/modules/roles/role.repository.js';
import { hashPassword } from '../src/shared/utils/password.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const enabled = Boolean(process.env.PG_TEST_DATABASE_URL) && process.env.REDIS_SESSION_TEST === '1';

test('HTTP tổng luồng với đủ role, PostgreSQL và Redis thật', { skip: !enabled }, async t => {
  const db = new TestDatabase({ connectionString: process.env.PG_TEST_DATABASE_URL });
  const client = createClient({ url: env.REDIS_URL, socket: { reconnectStrategy: false, connectTimeout: 3000 } });
  client.on('error', () => {});
  const namespace = `hrmss-flow-test:${randomBytes(10).toString('hex')}:`;
  let server;
  await db.connect();
  try {
    await client.connect();
    await db.query('BEGIN');
    // Mỗi nghiệp vụ dùng savepoint; cuối bài ROLLBACK toàn bộ fixture và thay đổi quyền.
    const transaction = async work => {
      await db.query('SAVEPOINT auth_action');
      try {
        const result = await work(db);
        await db.query('RELEASE SAVEPOINT auth_action');
        return result;
      } catch (error) {
        await db.query('ROLLBACK TO SAVEPOINT auth_action');
        await db.query('RELEASE SAVEPOINT auth_action');
        throw error;
      }
    };
    const users = createUserRepository(db);
    const sessions = createSessionRepository({ client, connect: async () => {}, namespace });
    const permissions = createPermissionRepository(db);
    // Quyền theo role đọc qua cache Redis; phải đọc trong cùng transaction của bài test (cuối bài ROLLBACK),
    // nếu không app dùng kết nối riêng và không thấy thay đổi quyền chưa commit.
    const accessControl = createAccessControl({ client, connect: async () => {}, namespace,
      repository: () => createRoleRepository(db) });
    // Tắt ân hạn refresh để bài "dùng lại refresh cũ" kiểm tra thu hồi ngay (ân hạn có test riêng ở refresh-session).
    const sessionService = createSessionService({ sessions, users, permissions, accessControl, refreshReuseGraceSeconds: 0 });
    const password = 'Test-' + randomBytes(12).toString('hex');
    const passwordHash = await hashPassword(password);
    const prefix = 'flow_' + randomBytes(5).toString('hex');
    const accounts = {};
    for (const role of ['ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN', 'CUSTOMER']) {
      const username = prefix + '_' + role.toLowerCase();
      const id = await users.insertAccount({ username, email: username + '@example.test', passwordHash, roleCode: role });
      await users.insertProfile({ userId: id, full_name: 'Fixture ' + role, phone: '0900000005' });
      accounts[role] = { id, username, email: username + '@example.test' };
    }
    server = createApp({ authService: createAuthService({ transaction }), sessionService,
      adminAccountService: createAdminAccountService({ transaction }) }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    // Kiểm tra envelope cho mọi phản hồi, không chỉ mã HTTP.
    async function request(path, { body, token, cookie, origin = env.CORS_ORIGIN[0] } = {}) {
      const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}),
          ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(cookie ? { Cookie: cookie } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const data = await response.json();
      assert.equal(data.success, response.ok);
      assert.equal(typeof data.code, 'string'); assert.equal(typeof data.message, 'string');
      assert.equal(Object.hasOwn(data, 'meta'), false);
      assert.equal(Object.hasOwn(data, 'requestId'), false);
      assert.match(response.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.ok(!JSON.stringify(data).includes('password_hash'));
      assert.ok(!JSON.stringify(data).includes(password));
      assert.equal(data.data?.refreshToken, undefined);
      if (!response.ok) { assert.equal(data.data, null); assert.ok(Array.isArray(data.errors)); }
      return { status: response.status, data, headers: response.headers,
        cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    // Đăng nhập fixture và giữ riêng token/cookie của từng nhóm phiên.
    async function login(role) {
      const result = await request('/auth/login', { body: { identifier: accounts[role].username, password } });
      assert.equal(result.status, 200);
      // Login trả JWT, thời gian hết hạn và account tối thiểu cho app; hồ sơ/quyền lấy qua /auth/me.
      assert.deepEqual(Object.keys(result.data.data).sort(), ['access_token', 'account', 'expires_in']);
      assert.deepEqual(result.data.data.account, { user_id: Number(accounts[role].id), username: accounts[role].username,
        email: accounts[role].email, role: { role_code: role } });
      assert.equal(result.data.data.expires_in, 900);
      const claims = JSON.parse(Buffer.from(result.data.data.access_token.split('.')[1], 'base64url'));
      assert.equal(claims.sub, String(accounts[role].id));
      assert.equal(claims.role, role);
      return { ...result, token: result.data.data.access_token };
    }
    const validBody = { username: prefix + '_child', email: prefix + '_child@example.test', password,
      confirm_password: password, full_name: 'Fixture child', phone: '0900000002', address: 'Địa chỉ test nội bộ, Hà Nội', role: 'ADMIN' };

    await t.test('route không tồn tại và API yêu cầu xác thực trả đúng envelope', async () => {
      assert.equal((await request('/auth/me')).status, 401);
      assert.equal((await request('/admin/accounts/customers', { body: validBody })).status, 401);
    });
    await t.test('đủ 5 role đăng nhập và /me chỉ trả đúng chủ token', async () => {
      for (const [role, account] of Object.entries(accounts)) {
        account.session = await login(role);
        const me = await request('/auth/me', { token: account.session.token });
        assert.equal(me.status, 200); assert.equal(me.data.data.account.user_id, account.id);
        assert.equal(me.data.data.account.role.role_code, role);
        assert.deepEqual(me.data.data.permissions, await permissions.findPermissionsByUserId(account.id));
        assert.equal(me.data.data.access_token, undefined);
        assert.equal(me.data.data.account.email, account.email);
        assert.equal(me.data.data.profile.full_name, 'Fixture ' + role);
      }
    });
    await t.test('hai CUSTOMER chỉ xem được profile của chính mình; chặn ID giả từ client', async () => {
      const customers = [];
      for (let index = 1; index <= 2; index++) {
        const body = { username: prefix + '_profile_' + index, email: prefix + '_profile_' + index + '@example.test',
          password, confirm_password: password, full_name: 'Customer profile ' + index, phone: '090000001' + index, address: 'Địa chỉ customer fixture ' + index + ', Hà Nội' };
        // Từ 06/11 (7f2b8a0) đăng ký công khai không bắt buộc phone/address, nhưng gửi lên thì phải đúng định dạng.
        assert.equal((await request('/auth/signup', { body: { ...body, phone: 'abc' } })).status, 400);
        assert.equal((await request('/auth/signup', { body: { ...body, address: 'HN' } })).status, 400);
        const signup = await request('/auth/signup', { body });
        assert.equal(signup.status, 201); assert.equal(signup.data.data.profile, undefined);
        const session = await request('/auth/login', { body: { identifier: body.username, password } });
        assert.equal(session.status, 200);
        customers.push({ id: signup.data.data.account.user_id, token: session.data.data.access_token, body });
      }
      for (const customer of customers) {
        const own = await request('/auth/profile', { token: customer.token });
        assert.equal(own.status, 200);
        assert.equal(own.data.data.user_id, customer.id);
        assert.equal(own.data.data.full_name, customer.body.full_name);
        assert.equal(own.data.data.phone, customer.body.phone);
        assert.equal(own.data.data.address, customer.body.address);
        assert.equal(own.data.data.account, undefined);
        assert.equal(own.data.data.permissions, undefined);
        const other = customers.find(value => value.id !== customer.id);
        assert.ok(!JSON.stringify(own.data).includes(other.body.email));
        // user_id trên query bị bỏ qua: danh tính chỉ lấy từ Bearer, không lộ hồ sơ người khác.
        const spoofed = await request('/auth/profile?user_id=' + other.id, { token: customer.token });
        assert.equal(spoofed.status, 200);
        assert.equal(spoofed.data.data.user_id, customer.id);
        assert.ok(!JSON.stringify(spoofed.data).includes(other.body.email));
        assert.equal((await request('/auth/profile/' + other.id, { token: customer.token })).status, 404);
      }
      assert.equal((await request('/auth/profile')).status, 401);
    });
    await t.test('email đăng nhập được chuẩn hóa; mật khẩu sai/tài khoản lạ trả cùng lỗi', async () => {
      const email = await request('/auth/login', { body: { identifier: ' ' + accounts.CUSTOMER.email.toUpperCase() + ' ', password } });
      assert.equal(email.status, 200);
      await sessionService.logout(email.data.data.access_token);
      const wrong = await request('/auth/login', { body: { identifier: accounts.ADMIN.username, password: 'WrongPassword!' } });
      const unknown = await request('/auth/login', { body: { identifier: prefix + '_missing', password } });
      assert.equal(wrong.status, 401); assert.equal(unknown.status, 401);
      assert.equal(wrong.data.code, unknown.data.code); assert.equal(wrong.data.message, unknown.data.message);
    });
    await t.test('signup luôn CUSTOMER, trùng dữ liệu trả 409', async () => {
      const { role, ...body } = validBody;
      const signup = await request('/auth/signup', { body });
      assert.equal(signup.status, 201); assert.equal(signup.data.data.account.role.role_code, 'CUSTOMER');
      assert.equal((await request('/auth/signup', { body })).status, 409);
      assert.equal((await request('/auth/signup', { body: { ...body, role: 'ADMIN' } })).status, 400);
    });
    // Tạo nhân sự dùng POST /users (kiểm tra ở users-regression.test.js). Ở đây kiểm tra quyền đọc lại từ DB mỗi request
    // qua POST /admin/accounts/customers (customer.create).
    await t.test('ADMIN thiếu customer.create bị từ chối; quyền khôi phục có hiệu lực ngay', async () => {
      const customerBody = { username: prefix + '_cust', email: prefix + '_cust@example.test', password,
        confirm_password: password, full_name: 'Fixture customer', phone: '0900000003', address: 'Địa chỉ test khách, Hà Nội' };
      const { rows: [grant] } = await db.query(`DELETE FROM hrmss.role_permission rp USING hrmss.role r, hrmss.permission p
        WHERE rp.role_id=r.role_id AND rp.permission_id=p.permission_id AND r.role_code='ADMIN'
        AND p.permission_code='customer.create' RETURNING rp.role_id::text,rp.permission_id::text`);
      assert.ok(grant);
      // API Roles tự xóa cache quyền khi sửa ma trận; ở đây sửa thẳng bằng SQL nên tự xóa như service làm.
      await accessControl.invalidateRole('ADMIN');
      assert.equal((await request('/admin/accounts/customers', { token: accounts.ADMIN.session.token, body: customerBody })).status, 403);
      await db.query('INSERT INTO hrmss.role_permission(role_id,permission_id) VALUES($1,$2)', [grant.role_id, grant.permission_id]);
      await accessControl.invalidateRole('ADMIN');
      assert.equal((await request('/admin/accounts/customers', { token: accounts.ADMIN.session.token, body: customerBody })).status, 201);
    });
    await t.test('role mới lấy từ DB ngay trên token cũ', async () => {
      await db.query(`UPDATE hrmss.user_account SET role_id=(SELECT role_id FROM hrmss.role WHERE role_code='TECHNICIAN') WHERE user_id=$1`, [accounts.MANAGER.id]);
      const me = await request('/auth/me', { token: accounts.MANAGER.session.token });
      assert.equal(me.data.data.account.role.role_code, 'TECHNICIAN');
      const refreshed = await request('/auth/refresh', { body: {}, cookie: accounts.MANAGER.session.cookie });
      assert.equal(refreshed.status, 200);
      assert.equal(JSON.parse(Buffer.from(refreshed.data.data.access_token.split('.')[1], 'base64url')).role, 'TECHNICIAN');
      await db.query(`UPDATE hrmss.user_account SET role_id=(SELECT role_id FROM hrmss.role WHERE role_code='MANAGER') WHERE user_id=$1`, [accounts.MANAGER.id]);
    });
    await t.test('tài khoản LOCKED bị chặn login, /me và refresh', async () => {
      await db.query("UPDATE hrmss.user_account SET account_status='LOCKED' WHERE user_id=$1", [accounts.OFFICE_STAFF.id]);
      assert.equal((await request('/auth/login', { body: { identifier: accounts.OFFICE_STAFF.username, password } })).status, 403);
      assert.equal((await request('/auth/me', { token: accounts.OFFICE_STAFF.session.token })).status, 401);
      assert.equal((await request('/auth/refresh', { body: {}, cookie: accounts.OFFICE_STAFF.session.cookie })).status, 401);
    });
    await t.test('access thực sự hết TTL vẫn refresh được, logout bằng cookie không cần Bearer', async () => {
      const session = await login('CUSTOMER');
      const access = namespace + 'hrmss:auth:' + digest(session.token);
      await client.pExpire(access, 1); await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(await client.exists(access), 0);
      assert.equal((await request('/auth/me', { token: session.token })).status, 401);
      const refreshed = await request('/auth/refresh', { body: {}, cookie: session.cookie });
      assert.equal(refreshed.status, 200);
      assert.equal((await request('/auth/logout', { body: {}, cookie: refreshed.cookie })).status, 200);
      assert.equal((await request('/auth/me', { token: refreshed.data.data.access_token })).status, 401);
    });
    await t.test('refresh/nhóm thực sự hết TTL bị từ chối, không tạo BL cho token đã hết hạn', async () => {
      const session = await login('CUSTOMER');
      const refreshHash = digest(session.cookie.split('=')[1]);
      const state = await sessions.findRefresh(refreshHash);
      await client.pExpire(namespace + 'hrmss:auth:refresh:' + refreshHash, 1);
      await client.pExpire(namespace + 'hrmss:auth:family:' + state.familyId, 1);
      await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal((await request('/auth/refresh', { body: {}, cookie: session.cookie })).status, 401);
      assert.equal(await client.exists(namespace + 'hrmss:auth:blacklist:refresh:' + refreshHash), 0);
    });
    await t.test('dùng lại refresh cũ qua HTTP thu hồi cả access/refresh mới', async () => {
      const session = await login('CUSTOMER');
      const refresh = await request('/auth/refresh', { body: {}, cookie: session.cookie });
      assert.equal(refresh.status, 200); assert.notEqual(refresh.cookie, session.cookie);
      assert.equal((await request('/auth/refresh', { body: {}, cookie: session.cookie })).status, 401);
      assert.equal((await request('/auth/me', { token: refresh.data.data.access_token })).status, 401);
      assert.equal((await request('/auth/refresh', { body: {}, cookie: refresh.cookie })).status, 401);
    });
    await t.test('logout chỉ một nhóm, logout-all chặn các nhóm còn lại nhưng giữ user khác', async () => {
      const first = await login('ADMIN'); const second = await login('ADMIN');
      assert.equal((await request('/auth/logout', { body: {}, token: first.token })).status, 200);
      assert.equal((await request('/auth/me', { token: first.token })).status, 401);
      assert.equal((await request('/auth/me', { token: second.token })).status, 200);
      assert.equal((await request('/auth/logout-all', { body: {}, token: second.token })).status, 200);
      for (const token of [second.token, accounts.ADMIN.session.token]) {
        assert.equal((await request('/auth/me', { token })).status, 401);
      }
      assert.equal((await request('/auth/me', { token: accounts.CUSTOMER.session.token })).status, 200);
      const next = await login('ADMIN');
      assert.equal((await request('/auth/me', { token: next.token })).status, 200);
    });
    await t.test('CSRF: refresh thiếu Origin hoặc Origin lạ trả 403; thiếu cookie trả 401', async () => {
      assert.equal((await request('/auth/refresh', { body: {}, origin: '' })).status, 403);
      assert.equal((await request('/auth/refresh', { body: {}, origin: 'https://evil.test' })).status, 403);
      assert.equal((await request('/auth/refresh', { body: {} })).status, 401);
    });
    await t.test('rate limit Redis thật: tối đa 20/IP/15 phút và HTTP trả 429', async () => {
      // Chỉ lần login sai được đếm: 20 lần sai/IP thì chặn; (tài khoản + IP) 10 lần; tổng theo tài khoản 100 lần/giờ.
      const fixture = digest('separate-rate-fixture');
      const otherId = digest('other-identifier');
      // allowLogin kiểm tra + giữ chỗ nguyên tử (mỗi lượt được phép = 1 lần sai cho tới khi releaseLoginAttempt).
      for (let i = 0; i < 20; i++) assert.equal(await sessions.allowLogin(fixture, digest('id-' + i)), true);
      assert.equal(await sessions.allowLogin(fixture, otherId), false);
      // 10 lần sai từ 1 IP chỉ chặn đúng cặp (tài khoản, IP) đó; IP khác vẫn được thử tài khoản này.
      const idFixture = digest('identifier-rate-fixture');
      const attackerIp = digest('attacker-ip');
      for (let i = 0; i < 10; i++) assert.equal(await sessions.allowLogin(attackerIp, idFixture), true);
      assert.equal(await sessions.allowLogin(attackerIp, idFixture), false);
      // Chủ tài khoản đăng nhập đúng từ IP khác: được phép, rồi trả lại lượt (bộ đếm cặp của IP đó về 0).
      const ownerIp = digest('owner-ip');
      assert.equal(await sessions.allowLogin(ownerIp, idFixture), true);
      await sessions.releaseLoginAttempt(ownerIp, idFixture);
      assert.equal(await client.exists(namespace + 'hrmss:auth:login-pair:' + idFixture + ':' + ownerIp), 0);
      // Gửi song song: script nguyên tử nên chỉ đúng 10 lượt được giữ chỗ cho 1 cặp (tài khoản, IP).
      const burstIp = digest('burst-ip');
      const burstId = digest('burst-identifier');
      const burst = await Promise.all(Array.from({ length: 30 }, () => sessions.allowLogin(burstIp, burstId)));
      assert.equal(burst.filter(Boolean).length, 10);
      // Trần tổng: 100 lần sai từ 10 IP (10 lần/IP) thì chặn tài khoản từ mọi IP; khóa tổng sống 1 giờ.
      for (let ip = 1; ip < 10; ip++) for (let i = 0; i < 10; i++) await sessions.allowLogin(digest('ip-' + ip), idFixture);
      assert.equal(await sessions.allowLogin(digest('fresh-ip'), idFixture), false);
      const ttl = await client.ttl(namespace + 'hrmss:auth:login-identifier:' + idFixture);
      assert.ok(ttl > 900 && ttl <= 3600);
      await client.set(namespace + 'hrmss:auth:attempt:' + digest('127.0.0.1'), '20', { EX: 900 });
      const limited = await request('/auth/login', { body: { identifier: accounts.ADMIN.username, password } });
      assert.equal(limited.status, 429); assert.equal(limited.data.code, 'LOGIN_RATE_LIMIT');
    });
    await t.test('kết nối Redis phiên bị đóng: HTTP trả 503 thay vì cho qua xác thực', async () => {
      await client.quit();
      const result = await request('/auth/me', { token: accounts.CUSTOMER.session.token });
      assert.equal(result.status, 503); assert.equal(result.data.code, 'SESSION_UNAVAILABLE');
    });
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    // Kết nối lại chỉ để dọn đúng vùng tên của bài test, không dùng FLUSHDB/FLUSHALL.
    if (!client.isOpen) await client.connect();
    for await (const key of client.scanIterator({ MATCH: namespace + '*', COUNT: 100 })) await client.del(key);
    await client.quit();
    await db.query('ROLLBACK'); await db.end();
    await pool.end(); if (redis.isOpen) await redis.quit();
  }
});
