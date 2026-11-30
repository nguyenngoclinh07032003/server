import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthService } from '../src/modules/auth/auth.service.js';
import { hashPassword, verifyPassword } from '../src/shared/utils/password.js';
import { checkAuthOrigin } from '../src/modules/auth/refresh-cookie.js';
import { env } from '../src/config/env.js';
import { once } from 'node:events';
import { createApp } from '../src/app.js';

test('profile validates fields and returns only public mapper fields', async () => {
  let calls = 0;
  const service = createAuthService({ transaction: fn => fn({}), repository: () => ({
    findAccountByIdForShare: async () => ({ account_status: 'ACTIVE' }),
    updateProfile: async (id, data) => { calls++; return { user_id: id, ...data, password_hash: 'hidden' }; },
  }) });
  await assert.rejects(service.updateProfile('1', { role: 'ADMIN' }), { status: 400 });
  assert.equal(calls, 0);
  const result = await service.updateProfile('1', { full_name: 'Updated' });
  assert.equal(result.full_name, 'Updated');
  assert.equal(result.password_hash, undefined);
});

test('password change rejects wrong password and revokes sessions only after update', async () => {
  let hash = await hashPassword('OldPassword123!');
  const calls = [];
  const service = createAuthService({ transaction: fn => fn({}), repository: () => ({
    findCredentialsByUserId: async () => ({ account_status: 'ACTIVE', password_hash: hash }),
    updatePassword: async (_id, value) => { calls.push('update'); hash = value; },
  }) });
  const session = { logoutAll: async id => { assert.equal(id, '1'); calls.push('revoke'); } };
  await assert.rejects(service.changePassword('1', { current_password: 'WrongPassword!',
    new_password: 'NewPassword123!', confirm_password: 'NewPassword123!' }, session), { status: 400, code: 'INVALID_CURRENT_PASSWORD' });
  assert.deepEqual(calls, []);
  await service.changePassword('1', { current_password: 'OldPassword123!',
    new_password: 'NewPassword123!', confirm_password: 'NewPassword123!' }, session);
  assert.deepEqual(calls, ['update', 'revoke']);
  assert.equal(await verifyPassword('NewPassword123!', hash), true);
});

test('auth Origin accepts every configured entry and rejects unknown origins', () => {
  for (const origin of env.CORS_ORIGIN) {
    let error;
    checkAuthOrigin({ path: '/refresh', headers: { origin } }, {}, value => { error = value; });
    assert.equal(error, undefined);
  }
  let error;
  checkAuthOrigin({ path: '/refresh', headers: { origin: 'https://untrusted.example.test' } }, {}, value => { error = value; });
  assert.equal(error.status, 403);
});

// Chỉ tin CORS_ORIGIN: localhost hoặc subdomain lạ không được đọc access_token từ /auth/refresh.
const unlistedOrigins = ['http://localhost:3999', 'http://127.0.0.1:4000',
  'http://evil.hrmss.cyou', 'https://evil.hrmss.cyou'].filter(origin => !env.CORS_ORIGIN.includes(origin));

test('auth Origin rejects localhost and hrmss.cyou origins missing from CORS_ORIGIN', () => {
  for (const origin of unlistedOrigins) {
    let error;
    checkAuthOrigin({ path: '/refresh', headers: { origin } }, {}, value => { error = value; });
    assert.equal(error?.status, 403, origin);
  }
});

test('CORS does not allow origins missing from CORS_ORIGIN', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    for (const origin of unlistedOrigins) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/`, { headers: { Origin: origin } });
      assert.equal(response.headers.get('access-control-allow-origin'), null, origin);
    }
    const allowed = await fetch(`http://127.0.0.1:${server.address().port}/`, { headers: { Origin: env.CORS_ORIGIN[0] } });
    assert.equal(allowed.headers.get('access-control-allow-origin'), env.CORS_ORIGIN[0]);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('profile ava_storage_reference rejects script URLs', async () => {
  const service = createAuthService({ transaction: fn => fn({}), repository: () => ({
    findAccountByIdForShare: async () => ({ account_status: 'ACTIVE' }),
    updateProfile: async (id, data) => ({ user_id: id, ...data }),
  }) });
  for (const value of ['javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', '//evil.example/a.png']) {
    await assert.rejects(service.updateProfile('1', { ava_storage_reference: value }), { status: 400 }, JSON.stringify(value));
  }
  for (const value of ['https://cdn.example.test/a.png', 'avatars/1.png', null]) {
    const result = await service.updateProfile('1', { ava_storage_reference: value });
    assert.equal(result.ava_storage_reference, value);
  }
});
