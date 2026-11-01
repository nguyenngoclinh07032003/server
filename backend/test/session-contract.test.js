import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { createSessionService } from '../src/services/session.service.js';
import { toSessionResult } from '../src/mappers/session.mapper.js';
import { toOwnProfile } from '../src/mappers/user.mapper.js';
import { hashPassword } from '../src/utils/password.js';
import { env } from '../src/config/env.js';

test('login contract, shared Bearer across endpoints and live role enforcement', async () => {
  const password = 'FixturePassword123!';
  const user = { user_id: '11', username: 'admin_fixture', role_code: 'ADMIN', account_status: 'ACTIVE',
    password_hash: await hashPassword(password), email: 'private@example.test' };
  const stored = new Map();
  const timestamp = '2026-11-01T00:00:00.000Z';
  const profile = toOwnProfile({ get: () => ({ ...user, role_id: '1', created_at: timestamp, updated_at: timestamp,
    role: { role_code: 'ADMIN', role_name: 'Quản trị viên' },
    profile: { user_id: user.user_id, full_name: 'Fixture', phone: '0900000001', address: 'Địa chỉ fixture',
      ava_storage_reference: 'avatars/fixture.png', created_at: timestamp, updated_at: timestamp,
      password_hash: 'DO_NOT_EXPOSE' } }) });
  const sessionService = createSessionService({
    sessions: { allowLogin: async () => true, create: async state => stored.set(state.accessHash, state.userId),
      find: async hash => stored.get(hash) },
    users: { findCredentialsByIdentifier: async identifier => identifier === user.username ? user : null,
      findAccountById: async () => user, findOwnProfileByUserId: async id => id === user.user_id ? profile : null },
    permissions: { findPermissionsByUserId: async () => ['user.create', 'user.read'] },
  });
  const server = createApp({ sessionService, adminAccountService: {
    listRoles: async () => ({ roles: ['ADMIN'] }),
  } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const response = await fetch(base + '/auth/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: env.CORS_ORIGIN[0] },
      body: JSON.stringify({ identifier: ' ADMIN_FIXTURE ', password }) });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ['code', 'data', 'message', 'success']);
    assert.deepEqual(body, { success: true, code: 'LOGIN_SUCCESS', message: 'Thành công.', data: {
      access_token: body.data.access_token, expires_in: 900, user_id: 11, role: 'ADMIN',
      permissions: ['user.create', 'user.read'],
    } });
    assert.match(body.data.access_token, /^[a-f0-9]{64}$/);
    assert.ok(stored.has(createHash('sha256').update(body.data.access_token).digest('hex')));
    assert.equal(response.headers.get('x-request-id'), null);
    assert.match(response.headers.get('set-cookie'), /HttpOnly/i);
    assert.ok(!JSON.stringify(body).includes(password));
    const headers = { Authorization: 'Bearer ' + body.data.access_token };
    const me = await fetch(base + '/auth/me', { headers });
    assert.equal(me.status, 200);
    const meBody = await me.json();
    assert.deepEqual(meBody, { success: true, code: 'OK', message: 'Thành công.',
      data: { ...profile, permissions: ['user.create', 'user.read'] } });
    assert.deepEqual(Object.keys(meBody.data.account).sort(),
      ['user_id', 'username', 'email', 'account_status', 'role', 'created_at', 'updated_at'].sort());
    assert.deepEqual(Object.keys(meBody.data.profile).sort(),
      ['user_id', 'full_name', 'phone', 'address', 'ava_storage_reference', 'created_at', 'updated_at'].sort());
    assert.deepEqual(meBody.data.account.role, { role_id: '1', role_code: 'ADMIN', role_name: 'Quản trị viên' });
    assert.equal(meBody.data.account.email, user.email);
    assert.equal(meBody.data.profile.address, 'Địa chỉ fixture');
    assert.equal(meBody.data.profile.ava_storage_reference, 'avatars/fixture.png');
    for (const field of ['password_hash', 'access_token', 'refreshToken', 'expires_in', 'requestId']) {
      assert.ok(!JSON.stringify(meBody).includes('"' + field + '"'));
    }
    assert.equal(me.headers.get('x-request-id'), null);
    const profileResponse = await fetch(base + '/auth/profile', { headers });
    assert.equal(profileResponse.status, 200);
    assert.deepEqual(await profileResponse.json(), {
      success: true, code: 'OK', message: 'Thành công.', data: profile.profile,
    });
    assert.equal(profileResponse.headers.get('x-request-id'), null);
    assert.deepEqual((await (await fetch(base + '/auth/profile?user_id=999', { headers })).json()).data, profile.profile);
    assert.equal((await fetch(base + '/auth/profile')).status, 401);
    assert.deepEqual((await (await fetch(base + '/auth/me?user_id=999', { headers })).json()).data.account, profile.account);
    assert.equal((await fetch(base + '/auth/me')).status, 401);
    assert.equal((await fetch(base + '/admin/accounts/roles', { headers })).status, 200);
    assert.equal((await fetch(base + '/settings/roles')).status, 401);
    for (const role of ['ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN']) {
      user.role_code = role;
      const settings = await fetch(base + '/settings/roles', { headers });
      assert.equal(settings.status, 200);
      assert.deepEqual((await settings.json()).data, { roles: ['ADMIN'] });
      if (role !== 'ADMIN') {
        const roles = await fetch(base + '/admin/accounts/roles', { headers });
        assert.equal(roles.status, 200);
        assert.deepEqual((await roles.json()).data, { roles: ['ADMIN'] });
        assert.equal((await fetch(base + '/admin/accounts', { headers })).status, 403);
        assert.equal((await fetch(base + '/admin/accounts', { method: 'POST', headers })).status, 403);
      }
    }
    user.role_code = 'CUSTOMER';
    assert.equal((await fetch(base + '/settings/roles', { headers })).status, 403);
    assert.equal((await fetch(base + '/admin/accounts/roles', { headers })).status, 403);
    user.account_status = 'LOCKED';
    user.role_code = 'ADMIN';
    assert.equal((await fetch(base + '/settings/roles', { headers })).status, 401);
    assert.equal((await fetch(base + '/auth/me', { headers })).status, 401);
    assert.equal((await fetch(base + '/auth/profile', { headers })).status, 401);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('invalid login input is rejected before credentials or session operations', async () => {
  const unexpected = async () => assert.fail('Invalid input reached storage');
  const service = createSessionService({ sessions: { allowLogin: unexpected },
    users: { findCredentialsByIdentifier: unexpected }, permissions: { findPermissionsByUserId: unexpected } });
  for (const input of [undefined, {}, { identifier: 'name', password: 'short' },
    { identifier: 'name', password: 'ValidPassword123!', role: 'ADMIN' }]) {
    await assert.rejects(service.login(input), { status: 400, code: 'VALIDATION_ERROR' });
  }
});

test('session result preserves BIGINT precision and remaining token lifetime', () => {
  const result = toSessionResult({ accessToken: 'access', refreshToken: 'refresh' },
    { user_id: '9223372036854775807', role_code: 'CUSTOMER' }, [], 120, 900);
  assert.equal(result.user_id, '9223372036854775807');
  assert.equal(result.expires_in, 120);
  assert.deepEqual(result.permissions, []);
  assert.equal(Object.hasOwn(result, 'account'), false);
});

test('refresh exposes only the agreed session fields even if service returns extra account data', async () => {
  const data = { access_token: 'a'.repeat(64), expires_in: 900, user_id: 11, role: 'ADMIN', permissions: ['user.read'] };
  const server = createApp({ sessionService: {
    refresh: async () => ({ ...data, account: { email: 'hidden@example.test' },
      refreshToken: 'b'.repeat(64), refreshExpiresIn: 3600 }),
  } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/refresh`, {
      method: 'POST', headers: { Origin: env.CORS_ORIGIN[0], Cookie: 'hrmss_refresh=' + 'c'.repeat(64) },
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, data);
    assert.equal(response.headers.get('x-request-id'), null);
    assert.match(response.headers.get('set-cookie'), /HttpOnly/i);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('own profile supports missing optional profile and reads current permissions', async () => {
  let codes = ['user.read'];
  const data = { account: { user_id: '11' }, profile: null };
  const service = createSessionService({ sessions: {},
    users: { findOwnProfileByUserId: async id => id === '11' ? data : null },
    permissions: { findPermissionsByUserId: async () => codes },
  });
  assert.deepEqual(await service.me('11'), { ...data, permissions: ['user.read'] });
  assert.equal(await service.profile('11'), null);
  codes = [];
  assert.deepEqual(await service.me('11'), { ...data, permissions: [] });
  await assert.rejects(service.me('999'), { status: 401 });
  await assert.rejects(service.profile('999'), { status: 401 });
});
