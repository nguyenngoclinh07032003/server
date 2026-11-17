// Nhân viên tạo tài khoản KHÁCH HÀNG hộ khách: POST /admin/accounts/customers (quyền customer.create).
// Ma trận VPS 17/11/2026: customer.create = ADMIN, MANAGER (OFFICE_STAFF không có).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createAdminAccountService } from '../src/modules/admin-accounts/admin-account.service.js';
import { createAdminAccountRoutes } from '../src/modules/admin-accounts/admin-account.routes.js';
import { errorHandler } from '../src/shared/middlewares/error-handler.js';
import { createAccountScope } from '../src/modules/roles/account-scope.js';
import { defaultPermissionsForRole } from '../src/shared/constants/permissions.js';
import { verifyPassword } from '../src/shared/utils/password.js';

function fixture() {
  const state = {
    accounts: { 3: { user_id: '3', role_code: 'MANAGER', account_status: 'ACTIVE' }, 4: { user_id: '4', role_code: 'TECHNICIAN', account_status: 'ACTIVE' },
      5: { user_id: '5', role_code: 'OFFICE_STAFF', account_status: 'ACTIVE' } },
    profiles: {}, verified: [], customers: [{ customer_id: '70', user_id: null, phone: '0987654321', customer_name: 'Bà Lan (tổng đài)' }],
    nextId: 100,
  };
  const users = {
    async findAccountByIdForShare(id) { return state.accounts[id] ?? null; },
    async insertAccount({ username, email, passwordHash, roleCode }) {
      if (Object.values(state.accounts).some((a) => a.username === username || a.email === email)) {
        throw Object.assign(new Error('dup'), { name: 'SequelizeUniqueConstraintError' });
      }
      const id = String(state.nextId++);
      state.accounts[id] = { user_id: id, username, email, password_hash: passwordHash, role_code: roleCode, account_status: 'ACTIVE' };
      return id;
    },
    async insertProfile({ userId, full_name, phone, address }) { state.profiles[userId] = { user_id: userId, full_name, phone, address }; },
    async markEmailVerified(userId) { state.verified.push(userId); },
    async linkOrCreateCustomer({ userId, name, phones, email }) {
      const existing = state.customers.find((c) => c.user_id === null && phones.includes(c.phone));
      if (existing) { Object.assign(existing, { user_id: userId, customer_name: name, email }); return { customer_id: existing.customer_id, linked: true }; }
      const row = { customer_id: String(200 + state.customers.length), user_id: userId, phone: phones[0], customer_name: name, email };
      state.customers.push(row);
      return { customer_id: row.customer_id, linked: false };
    },
    async findAccountById(id) { return state.accounts[id] ?? null; },
    async findProfileByUserId(id) { return state.profiles[id] ?? null; },
  };
  const service = createAdminAccountService({
    transaction: async (work) => work({}),
    repository: () => users,
    accountScope: createAccountScope({ permissionsForRole: async (code) => defaultPermissionsForRole(code) }),
  });
  return { state, service };
}

const body = (extra = {}) => ({ username: 'khachmoi', email: 'khachmoi@example.test', password: 'Matkhau@123', confirm_password: 'Matkhau@123',
  full_name: 'Khách Mới', phone: '0912345678', ...extra });

test('Tạo khách hộ: role CUSTOMER, email đã xác thực, có hồ sơ khách; SĐT trùng khách tổng đài thì nối vào hồ sơ đó', async () => {
  const { state, service } = fixture();
  const created = await service.createCustomerAccount('3', body());
  const id = String(created.account.user_id);
  assert.equal(state.accounts[id].role_code, 'CUSTOMER');
  assert.ok(await verifyPassword('Matkhau@123', state.accounts[id].password_hash), 'mật khẩu được băm');
  assert.deepEqual(state.verified, [id], 'email coi như đã xác thực');
  assert.deepEqual(created.customer, { customer_id: 200 + 1, linked_existing: false });
  assert.equal(created.profile.full_name, 'Khách Mới');
  assert.ok(!JSON.stringify(created).includes('password'), 'không trả mật khẩu / hash');

  // Khách đã gọi tổng đài (hồ sơ không tài khoản, SĐT 0987654321) -> nhập +84 vẫn nối đúng hồ sơ, không tạo trùng.
  const linked = await service.createCustomerAccount('3', body({ username: 'balan', email: 'balan@example.test', phone: '+84987654321', full_name: 'Bà Lan' }));
  assert.deepEqual(linked.customer, { customer_id: 70, linked_existing: true });
  assert.equal(state.customers.find((c) => c.customer_id === '70').user_id, String(linked.account.user_id));
  assert.equal(state.profiles[String(linked.account.user_id)].phone, '0987654321', 'SĐT chuẩn hóa về dạng 0…');
});

test('Tạo khách hộ: thiếu SĐT / sai xác nhận mật khẩu / gửi role -> 400; trùng username -> 409; thợ, nhân viên văn phòng không có quyền -> 403', async () => {
  const { service } = fixture();
  await assert.rejects(service.createCustomerAccount('3', body({ phone: undefined })), { status: 400 });
  await assert.rejects(service.createCustomerAccount('3', body({ confirm_password: 'Khac@1234' })), { status: 400 });
  await assert.rejects(service.createCustomerAccount('3', body({ role: 'ADMIN' })), { status: 400 });
  await service.createCustomerAccount('3', body());
  await assert.rejects(service.createCustomerAccount('3', body()), { status: 409, code: 'ACCOUNT_ALREADY_EXISTS' });
  await assert.rejects(service.createCustomerAccount('4', body({ username: 'x2', email: 'x2@example.test' })), { status: 403 });
  await assert.rejects(service.createCustomerAccount('5', body({ username: 'x3', email: 'x3@example.test' })), { status: 403 });
});

test('Route POST /admin/accounts/customers: 401 chưa đăng nhập, 403 thiếu customer.create, 201 CUSTOMER_ACCOUNT_CREATED', async (t) => {
  const { service } = fixture();
  const sessionService = {
    authenticate: async (token) => ({ manager: { user_id: '3', role: { role_code: 'MANAGER' } }, office: { user_id: '5', role: { role_code: 'OFFICE_STAFF' } } }[token]
      ?? { user_id: '4', role: { role_code: 'TECHNICIAN' } }),
    permissionsFor: async (account) => defaultPermissionsForRole(account.role.role_code),
  };
  const app = express();
  app.use(express.json());
  app.use('/admin/accounts', createAdminAccountRoutes(service, sessionService));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = (token) => fetch(`http://127.0.0.1:${server.address().port}/admin/accounts/customers`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body()),
  });
  assert.equal((await call(null)).status, 401);
  assert.equal((await call('tech')).status, 403);
  assert.equal((await call('office')).status, 403);
  const ok = await call('manager');
  assert.equal(ok.status, 201);
  assert.equal((await ok.json()).code, 'CUSTOMER_ACCOUNT_CREATED');
});
