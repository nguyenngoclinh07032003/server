import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createCustomerService } from '../src/services/customer.service.js';
import { createAuthService } from '../src/services/auth.service.js';
import { hashPassword } from '../src/utils/password.js';

test('Customer: profile update, change-password with session logout, and address management', async () => {
  const validToken = 'b'.repeat(64);
  const mockUser = {
    user_id: '10',
    username: 'cust01',
    email: 'cust01@example.com',
    account_status: 'ACTIVE',
    role: {
      role_id: '2',
      role_code: 'CUSTOMER',
      role_name: 'Customer',
    },
  };
  let currentPasswordHash = await hashPassword('OldPass123!');
  let mockProfile = {
    user_id: '10',
    full_name: 'Customer Original',
    phone: '0911223344',
    ava_storage_reference: null,
  };
  let loggedOutUserId = null;

  const userRepo = {
    findAccountById: async (id) => (id === '10' ? mockUser : null),
    findCredentialsByIdentifier: async () => ({ ...mockUser, password_hash: currentPasswordHash }),
    findProfileByUserId: async (id) => (id === '10' ? mockProfile : null),
    updatePassword: async (_id, hash) => {
      currentPasswordHash = hash;
    },
    updateProfile: async (_id, fields) => {
      mockProfile = { ...mockProfile, ...fields };
      return mockProfile;
    },
  };

  const addresses = [];
  let nextAddressId = 1;
  const customerRepo = {
    ensureCustomerByUserId: async (userId) => ({
      customer_id: '100',
      user_id: userId,
      customer_name: mockProfile.full_name,
      phone: mockProfile.phone,
      email: mockUser.email,
    }),
    findCustomerByUserId: async (userId) => ({
      customer_id: '100',
      user_id: userId,
    }),
    clearDefaultAddress: async () => {
      for (const a of addresses) a.is_default = false;
    },
    listAddresses: async () => addresses,
    insertAddress: async (customerId, input) => {
      const item = { address_id: String(nextAddressId++), customer_id: customerId, ...input };
      addresses.push(item);
      return item;
    },
    updateAddress: async (addressId, _customerId, input) => {
      const idx = addresses.findIndex((a) => a.address_id === String(addressId));
      if (idx === -1) return null;
      addresses[idx] = { ...addresses[idx], ...input };
      return addresses[idx];
    },
    deleteAddress: async (addressId) => {
      const idx = addresses.findIndex((a) => a.address_id === String(addressId));
      if (idx === -1) return false;
      addresses.splice(idx, 1);
      return true;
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

  const authService = createAuthService({
    repository: () => userRepo,
  });

  const customerService = createCustomerService({
    transaction: async (cb) => cb({}),
    customerRepository: () => customerRepo,
    userRepository: () => userRepo,
  });

  const server = createApp({ authService, sessionService, customerService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { Authorization: `Bearer ${validToken}`, 'Content-Type': 'application/json' };

  try {
    // 1. Cập nhật hồ sơ cá nhân
    const updateProfileRes = await fetch(`${base}/auth/me/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ full_name: 'Customer Renamed', phone: '0988776655' }),
    });
    assert.equal(updateProfileRes.status, 200);
    const profileData = await updateProfileRes.json();
    assert.equal(profileData.data.profile.full_name, 'Customer Renamed');
    assert.equal(profileData.data.profile.phone, '0988776655');

    // 2. Đổi mật khẩu
    const wrongPassRes = await fetch(`${base}/auth/change-password`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        current_password: 'WrongPassword!',
        new_password: 'NewPassword123!',
        confirm_password: 'NewPassword123!',
      }),
    });
    assert.equal(wrongPassRes.status, 400);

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

    // 3. Customer Profile
    const custProfileRes = await fetch(`${base}/customer/profile`, { headers });
    assert.equal(custProfileRes.status, 200);
    const custBody = await custProfileRes.json();
    assert.equal(custBody.data.customer.customer_id, '100');

    // 4. Thêm địa chỉ mới
    const addAddrRes = await fetch(`${base}/customer/addresses`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        address_text: '123 Đường Cầu Giấy, Hà Nội',
        contact_name: 'Khánh',
        contact_phone: '0988776655',
        is_default: true,
      }),
    });
    assert.equal(addAddrRes.status, 201);
    const addrBody = await addAddrRes.json();
    assert.equal(addrBody.data.address.address_id, '1');

    // 5. Lấy danh sách địa chỉ
    const listAddrRes = await fetch(`${base}/customer/addresses`, { headers });
    assert.equal(listAddrRes.status, 200);
    const listBody = await listAddrRes.json();
    assert.equal(listBody.data.items.length, 1);

    // 6. Sửa địa chỉ
    const editAddrRes = await fetch(`${base}/customer/addresses/1`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ contact_name: 'Nguyễn Xuân Khánh' }),
    });
    assert.equal(editAddrRes.status, 200);
    const editBody = await editAddrRes.json();
    assert.equal(editBody.data.address.contact_name, 'Nguyễn Xuân Khánh');

    // 7. Xóa địa chỉ
    const delAddrRes = await fetch(`${base}/customer/addresses/1`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(delAddrRes.status, 200);

    const listEmptyRes = await fetch(`${base}/customer/addresses`, { headers });
    const emptyBody = await listEmptyRes.json();
    assert.equal(emptyBody.data.items.length, 0);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
