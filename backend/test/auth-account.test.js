import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createAuthService } from '../src/modules/auth/auth.service.js';
import { hashPassword } from '../src/shared/utils/password.js';

test('Auth: cập nhật hồ sơ của chính mình và đổi mật khẩu thu hồi phiên', async () => {
  const validToken = 'b'.repeat(64);
  const mockUser = {
    user_id: '10',
    username: 'cust01',
    email: 'cust01@example.com',
    account_status: 'ACTIVE',
    role: { role_id: '2', role_code: 'CUSTOMER', role_name: 'Customer' },
  };
  let currentPasswordHash = await hashPassword('OldPass123!');
  let mockProfile = { user_id: '10', full_name: 'Customer Original', phone: '0911223344', ava_storage_reference: null };
  let loggedOutUserId = null;

  const userRepo = {
    findAccountById: async (id) => (id === '10' ? mockUser : null),
    findCredentialsByIdentifier: async () => ({ ...mockUser, password_hash: currentPasswordHash }),
    findAccountByIdForShare: async (id) => (id === '10' ? mockUser : null),
    findCredentialsByUserId: async (id) => (id === '10' ? { ...mockUser, password_hash: currentPasswordHash } : null),
    findProfileByUserId: async (id) => (id === '10' ? mockProfile : null),
    updatePassword: async (_id, hash) => {
      currentPasswordHash = hash;
    },
    updateProfile: async (_id, fields) => {
      mockProfile = { ...mockProfile, ...fields };
      return mockProfile;
    },
  };
  const sessionService = {
    authenticate: async (token) => {
      if (token === validToken) return mockUser;
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHORIZED' });
    },
    getProfile: async () => mockProfile,
    logoutAll: async (userId) => {
      loggedOutUserId = userId;
    },
  };
  const authService = createAuthService({ transaction: async (cb) => cb({}), repository: () => userRepo });

  const server = createApp({ authService, sessionService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { Authorization: `Bearer ${validToken}`, 'Content-Type': 'application/json' };

  try {
    const updateProfileRes = await fetch(`${base}/auth/me/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ full_name: 'Customer Renamed', phone: '0988776655' }),
    });
    assert.equal(updateProfileRes.status, 200);
    const profileData = await updateProfileRes.json();
    assert.equal(profileData.data.profile.full_name, 'Customer Renamed');

    const changePassRes = await fetch(`${base}/auth/change-password`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        current_password: 'OldPass123!',
        new_password: 'NewPassword123!',
        confirm_password: 'NewPassword123!',
      }),
    });
    assert.equal(changePassRes.status, 200);
    assert.equal(loggedOutUserId, '10');
  } finally {
    server.close();
  }
});
