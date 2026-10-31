import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthService } from '../src/services/auth.service.js';
import { hashPassword, verifyPassword } from '../src/utils/password.js';
import { checkAuthOrigin } from '../src/utils/refresh-cookie.js';
import { env } from '../src/config/env.js';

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
    new_password: 'NewPassword123!', confirm_password: 'NewPassword123!' }, session), { status: 401 });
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
