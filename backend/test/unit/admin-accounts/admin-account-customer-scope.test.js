import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminAccountService } from '../../../src/modules/admin-accounts/admin-account.service.js';

// Repository giả: ghi lại bộ lọc gửi xuống, có 1 khách và 1 nhân viên.
function setup() {
  const filters = [];
  const accounts = {
    1: { user_id: '1', username: 'khach01', role_code: 'CUSTOMER', account_status: 'ACTIVE' },
    2: { user_id: '2', username: 'staff01', role_code: 'OFFICE_STAFF', account_status: 'ACTIVE' },
  };
  const users = {
    async listAccounts(filter) { filters.push(filter); return { items: [], total: 0 }; },
    async findAccountById(id) { return accounts[id] ?? null; },
    async findProfileByUserId() { return null; },
  };
  const service = createAdminAccountService({
    transaction: async (work) => work({}),
    repository: () => users,
    permissionRepository: () => ({ findPermissionsByUserId: async () => [] }),
  });
  return { service, filters };
}

test('customer.read: danh sách luôn lọc CUSTOMER, xin role khác bị 403; account.read giữ nguyên bộ lọc', async () => {
  const { service, filters } = setup();
  await service.listAccounts({}, { customersOnly: true });
  await service.listAccounts({ role: 'CUSTOMER', search: 'an' }, { customersOnly: true });
  assert.deepEqual(filters.map((f) => f.role), ['CUSTOMER', 'CUSTOMER']);
  await assert.rejects(service.listAccounts({ role: 'ADMIN' }, { customersOnly: true }), { status: 403, code: 'FORBIDDEN' });
  await service.listAccounts({ role: 'ADMIN' });
  await service.listAccounts({});
  assert.deepEqual(filters.slice(2).map((f) => f.role), ['ADMIN', undefined]);
});

test('customer.read: chi tiết chỉ trả tài khoản CUSTOMER, tài khoản khác 404 như không tồn tại', async () => {
  const { service } = setup();
  assert.equal((await service.getAccountDetail('1', { customersOnly: true })).account.role.role_code, 'CUSTOMER');
  await assert.rejects(service.getAccountDetail('2', { customersOnly: true }), { status: 404, code: 'ACCOUNT_NOT_FOUND' });
  assert.equal((await service.getAccountDetail('2')).account.role.role_code, 'OFFICE_STAFF');
});
