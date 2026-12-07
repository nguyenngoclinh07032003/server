import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { LOGIN_LIMITS } from '../src/modules/auth/session.repository.js';
import { toSessionResult } from '../src/modules/auth/session.mapper.js';
import { toOwnProfile } from '../src/modules/users/user.mapper.js';
import { hashPassword } from '../src/shared/utils/password.js';
import { env } from '../src/config/env.js';
import { defaultPermissionsForRole } from '../src/shared/constants/permissions.js';

test('login contract, shared Bearer across endpoints and live role enforcement', async () => {
  const password = 'FixturePassword123!';
  const user = { user_id: '11', username: 'admin_fixture', role_code: 'ADMIN', account_status: 'ACTIVE',
    password_hash: await hashPassword(password), email: 'private@example.test' };
  const stored = new Map();
  const lastLogins = [];
  const timestamp = '2026-11-01T00:00:00.000Z';
  const profile = toOwnProfile({ get: () => ({ ...user, role_id: '1', created_at: timestamp, updated_at: timestamp,
    role: { role_code: 'ADMIN', role_name: 'Quản trị viên' },
    profile: { user_id: user.user_id, full_name: 'Fixture', phone: '0900000001', address: 'Địa chỉ fixture',
      ava_storage_reference: 'avatars/fixture.png', created_at: timestamp, updated_at: timestamp,
      password_hash: 'DO_NOT_EXPOSE' } }) });
  const sessionService = createSessionService({
    sessions: { allowLogin: async () => true, releaseLoginAttempt: async () => {}, create: async state => stored.set(state.accessHash, state.userId),
      find: async hash => stored.get(hash) },
    users: { findCredentialsByIdentifier: async identifier => identifier === user.username ? user : null,
      findAccountById: async () => user, updateLastLogin: async id => lastLogins.push(id), findOwnProfileByUserId: async id => id === user.user_id ? profile : null },
    permissions: { findPermissionsByUserId: async () => ['user.create', 'user.read'] },
    // Không chạm Redis thật: quyền theo ma trận mặc định (giống dữ liệu migration seed).
    accessControl: { forRole: async (roleCode) => defaultPermissionsForRole(roleCode) },
  });
  const listScopes = [];
  const server = createApp({ sessionService, adminAccountService: {
    listRoles: async () => ({ roles: ['ADMIN'] }),
    listAccounts: async (_query, scope) => { listScopes.push(scope); return { items: [], pagination: {} }; },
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
    assert.deepEqual(body, { success: true, code: 'LOGIN_SUCCESS', message: 'Success.', data: {
      access_token: body.data.access_token, expires_in: 900,
      account: { user_id: 11, username: 'admin_fixture', email: 'private@example.test', role: { role_code: 'ADMIN' } },
    } });
    // Access token là JWT HS256: sub/role đọc được, exp = iat + 15 phút, không chứa email.
    const [header, payload] = body.data.access_token.split('.').slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url')));
    assert.deepEqual(header, { alg: 'HS256', typ: 'JWT' });
    assert.equal(payload.sub, '11');
    assert.equal(payload.role, 'ADMIN');
    assert.equal(payload.exp - payload.iat, 900);
    assert.ok(!JSON.stringify(payload).includes(user.email));
    assert.deepEqual(lastLogins, [user.user_id]);
    assert.ok(stored.has(createHash('sha256').update(body.data.access_token).digest('hex')));
    assert.match(response.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
    assert.match(response.headers.get('set-cookie'), /HttpOnly/i);
    assert.ok(!JSON.stringify(body).includes(password));
    const headers = { Authorization: 'Bearer ' + body.data.access_token };
    // Sửa payload hoặc chữ ký thì chữ ký không khớp -> 401.
    const [h, p, s] = body.data.access_token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), sub: '12' })).toString('base64url');
    // Đổi ký tự đầu của chữ ký để luôn khác chữ ký thật (tránh trường hợp hiếm 1/1024 chữ ký ngẫu nhiên kết thúc sẵn bằng "AA").
    const tamperedSig = `${s[0] === 'A' ? 'B' : 'A'}${s.slice(1)}`;
    for (const bad of [`${h}.${forged}.${s}`, `${h}.${p}.${tamperedSig}`, 'a'.repeat(64)]) {
      assert.equal((await fetch(base + '/auth/me', { headers: { Authorization: 'Bearer ' + bad } })).status, 401);
    }
    const me = await fetch(base + '/auth/me', { headers });
    assert.equal(me.status, 200);
    const meBody = await me.json();
    assert.deepEqual(meBody, { success: true, code: 'OK', message: 'Success.',
      data: { ...profile, permissions: ['user.create', 'user.read'] } });
    assert.deepEqual(Object.keys(meBody.data.account).sort(),
      ['user_id', 'username', 'email', 'account_status', 'role', 'created_at', 'updated_at'].sort());
    assert.deepEqual(Object.keys(meBody.data.profile).sort(),
      ['user_id', 'full_name', 'phone', 'address', 'ava_storage_reference', 'avatar_url', 'created_at', 'updated_at'].sort());
    assert.deepEqual(meBody.data.account.role, { role_id: '1', role_code: 'ADMIN', role_name: 'Quản trị viên' });
    assert.equal(meBody.data.account.email, user.email);
    assert.equal(meBody.data.profile.address, 'Địa chỉ fixture');
    assert.equal(meBody.data.profile.ava_storage_reference, 'avatars/fixture.png');
    for (const field of ['password_hash', 'access_token', 'refreshToken', 'expires_in', 'requestId']) {
      assert.ok(!JSON.stringify(meBody).includes('"' + field + '"'));
    }
    assert.match(me.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
    const profileResponse = await fetch(base + '/auth/profile', { headers });
    assert.equal(profileResponse.status, 200);
    assert.deepEqual(await profileResponse.json(), {
      success: true, code: 'OK', message: 'Success.', data: profile.profile,
    });
    assert.match(profileResponse.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
    assert.deepEqual((await (await fetch(base + '/auth/profile?user_id=999', { headers })).json()).data, profile.profile);
    assert.equal((await fetch(base + '/auth/profile')).status, 401);
    assert.deepEqual((await (await fetch(base + '/auth/me?user_id=999', { headers })).json()).data.account, profile.account);
    assert.equal((await fetch(base + '/auth/me')).status, 401);
    assert.equal((await fetch(base + '/settings/roles')).status, 401);
    for (const role of ['ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN']) {
      user.role_code = role;
      const settings = await fetch(base + '/settings/roles', { headers });
      // role.read theo ma trận VPS 17/11/2026: chỉ ADMIN, MANAGER.
      if (['ADMIN', 'MANAGER'].includes(role)) {
        assert.equal(settings.status, 200, role);
        assert.deepEqual((await settings.json()).data, { roles: ['ADMIN'] });
      } else assert.equal(settings.status, 403, role);
      // Danh sách: ADMIN (account.read) xem mọi tài khoản; MANAGER/OFFICE_STAFF (customer.read) chỉ khách hàng; thợ bị chặn.
      const list = await fetch(base + '/admin/accounts', { headers });
      if (role === 'TECHNICIAN') assert.equal(list.status, 403);
      else {
        assert.equal(list.status, 200, role);
        assert.deepEqual(listScopes.pop(), { customersOnly: role !== 'ADMIN' }, role);
      }
      // Tạo nhân sự đã chuyển hẳn sang POST /users: route cũ không còn.
      assert.equal((await fetch(base + '/admin/accounts', { method: 'POST', headers })).status, 404, role);
    }
    user.role_code = 'CUSTOMER';
    assert.equal((await fetch(base + '/settings/roles', { headers })).status, 403);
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
    { user_id: '9223372036854775807', username: 'u', email: null, role_code: 'CUSTOMER' }, 120, 900);
  assert.deepEqual(result, { access_token: 'access', expires_in: 120,
    account: { user_id: '9223372036854775807', username: 'u', email: '', role: { role_code: 'CUSTOMER' } },
    refreshToken: 'refresh', refreshExpiresIn: 120 });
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

test('login rate limit: checked before password verification, failures counted per IP, per identifier+IP and per identifier', async () => {
  const password = 'FixturePassword123!';
  const user = { user_id: '12', username: 'rate_fixture', role_code: 'CUSTOMER', account_status: 'ACTIVE',
    password_hash: await hashPassword(password) };
  // Bộ đếm giả mô phỏng đúng 3 giới hạn của LOGIN_LIMITS (bỏ qua thời hạn cửa sổ).
  const counts = new Map();
  const calls = [];
  let verified = 0;
  const keysOf = (ipHash, idHash) => ({ ip: 'ip:' + ipHash, pair: 'pair:' + idHash + ':' + ipHash, id: 'id:' + idHash });
  // Mô phỏng script Lua: kiểm tra + giữ chỗ trong cùng 1 bước đồng bộ (nguyên tử như Redis), trả lại khi đúng mật khẩu.
  const sessions = {
    async allowLogin(ipHash, idHash) {
      calls.push(['check', ipHash, idHash]);
      const k = keysOf(ipHash, idHash);
      const ok = (counts.get(k.ip) ?? 0) < LOGIN_LIMITS.ip && (counts.get(k.pair) ?? 0) < LOGIN_LIMITS.identifierIp
        && (counts.get(k.id) ?? 0) < LOGIN_LIMITS.identifier;
      if (ok) for (const key of Object.values(k)) counts.set(key, (counts.get(key) ?? 0) + 1);
      return ok;
    },
    async releaseLoginAttempt(ipHash, idHash) {
      calls.push(['release', ipHash, idHash]);
      for (const key of Object.values(keysOf(ipHash, idHash))) counts.set(key, Math.max(0, (counts.get(key) ?? 0) - 1));
    },
    async create() {},
  };
  const service = createSessionService({ sessions, jwtSecret: 'rate-limit-secret-'.padEnd(40, 'x'), users: {
    async findCredentialsByIdentifier(identifier) { verified += 1; return identifier === user.username ? user : null; },
    async updateLastLogin() {},
  } });
  assert.deepEqual({ ...LOGIN_LIMITS }, { ip: 20, identifierIp: 10, identifier: 100, windowSeconds: 900, identifierWindowSeconds: 3600 });
  // Login đúng không bị đếm.
  for (let i = 0; i < 12; i++) await service.login({ identifier: user.username, password }, '10.0.0.1');
  assert.equal(calls.filter(([kind]) => kind === 'release').length, 12);
  assert.ok([...counts.values()].every((n) => n === 0));
  // Identifier chuẩn hóa (trim + chữ thường) trước khi băm; không lưu identifier thô.
  const idHash = calls[0][2];
  assert.match(idHash, /^[0-9a-f]{64}$/);
  assert.ok(!calls.flat().includes(user.username));
  // Kẻ tấn công sai 10 lần từ 1 IP: chính IP đó bị chặn với tài khoản này (cả mật khẩu đúng), trước khi đọc tài khoản.
  for (let i = 0; i < 10; i++) {
    await assert.rejects(service.login({ identifier: ' RATE_FIXTURE ', password: 'WrongPassword123!' }, '10.6.6.6'),
      { status: 401 });
  }
  const before = verified;
  await assert.rejects(service.login({ identifier: user.username, password }, '10.6.6.6'),
    { status: 429, code: 'LOGIN_RATE_LIMIT' });
  assert.equal(verified, before);
  // ...nhưng không khóa được chủ tài khoản: đăng nhập từ IP khác vẫn thành công.
  await service.login({ identifier: user.username, password }, '10.0.0.1');
  // Trần tổng theo tài khoản (nhiều IP): chạm 100 lần sai / giờ thì chặn từ mọi IP, kể cả IP mới.
  counts.set('id:' + idHash, LOGIN_LIMITS.identifier - 1);
  await assert.rejects(service.login({ identifier: user.username, password: 'WrongPassword123!' }, '10.7.7.7'), { status: 401 });
  await assert.rejects(service.login({ identifier: user.username, password }, '10.8.8.8'),
    { status: 429, code: 'LOGIN_RATE_LIMIT' });
  // Tài khoản không tồn tại: cùng 401 khi sai, cùng 429 khi vượt giới hạn (không lộ tài khoản có thật), IP khác vẫn 401.
  for (let i = 0; i < 10; i++) {
    await assert.rejects(service.login({ identifier: 'ghost_user', password }, '10.1.0.1'), { status: 401 });
  }
  await assert.rejects(service.login({ identifier: 'ghost_user', password }, '10.1.0.1'),
    { status: 429, code: 'LOGIN_RATE_LIMIT' });
  await assert.rejects(service.login({ identifier: 'ghost_user', password }, '10.1.0.2'), { status: 401 });
  // Giới hạn theo IP vẫn giữ: 20 lần sai từ 1 IP (nhiều tài khoản khác nhau) thì IP đó bị chặn với mọi tài khoản.
  for (let i = 0; i < 20; i++) {
    await assert.rejects(service.login({ identifier: 'spray_' + i, password }, '10.2.0.1'), { status: 401 });
  }
  await assert.rejects(service.login({ identifier: user.username, password }, '10.2.0.1'),
    { status: 429, code: 'LOGIN_RATE_LIMIT' });
  // Gửi song song (burst): lượt được giữ chỗ trước khi băm mật khẩu nên đúng 10 request được thử, phần còn lại 429.
  const burst = await Promise.allSettled(Array.from({ length: 30 }, () =>
    service.login({ identifier: 'burst_target', password: 'WrongPassword123!' }, '10.3.0.1')));
  assert.equal(burst.filter((r) => r.reason?.status === 401).length, LOGIN_LIMITS.identifierIp);
  assert.equal(burst.filter((r) => r.reason?.status === 429).length, 30 - LOGIN_LIMITS.identifierIp);
});

test('refresh passes the configured reuse grace window to the atomic rotation', async () => {
  const user = { user_id: '13', username: 'grace_fixture', role_code: 'CUSTOMER', account_status: 'ACTIVE' };
  const rotations = [];
  const sessions = {
    async findRefresh() { return { userId: '13', familyId: 'f'.repeat(64), generation: 'g' }; },
    async rotate(args) { rotations.push(args); return 60_000; },
  };
  const users = { async findAccountById() { return user; } };
  const token = 'a'.repeat(64);
  await createSessionService({ sessions, users, refreshReuseGraceSeconds: 45 }).refresh(token);
  await createSessionService({ sessions, users }).refresh(token);
  assert.deepEqual(rotations.map((r) => r.graceSeconds), [45, env.REFRESH_REUSE_GRACE_SECONDS]);
});
