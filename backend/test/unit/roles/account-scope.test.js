import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccountScope } from '../../../src/modules/roles/account-scope.js';
import { defaultPermissionsForRole } from '../../../src/shared/constants/permissions.js';

// Ma trận mặc định + hai role tự tạo để kiểm tra phân quyền tùy ý.
const custom = {
  KE_TOAN: ['user.read.all', 'user.update', 'request.read.all'],
  // user.manage chỉ ADMIN có (ma trận VPS 17/11/2026) -> MANAGER không quản lý được role này.
  SYSADMIN: ['role.read', 'role.permission.manage', 'user.read.all', 'user.manage'],
};
const permissionsForRole = async (code) => custom[code] ?? defaultPermissionsForRole(code);
const scope = createAccountScope({ permissionsForRole });
const actorOf = async (roleCode) => ({ roleCode, permissions: new Set(await permissionsForRole(roleCode)) });

test('ma trận mặc định cho đúng kết quả như luật cứng cũ của MANAGER', async () => {
  const manager = await actorOf('MANAGER');
  for (const code of ['OFFICE_STAFF', 'TECHNICIAN', 'CUSTOMER']) assert.equal(await scope.isBelow(manager, code), true, code);
  for (const code of ['MANAGER', 'ADMIN']) assert.equal(await scope.isBelow(manager, code), false, code);
});

test('ADMIN quản lý mọi role; không ai khác đụng được ADMIN', async () => {
  const admin = await actorOf('ADMIN');
  for (const code of ['ADMIN', 'MANAGER', 'KE_TOAN', 'SYSADMIN']) assert.equal(await scope.isBelow(admin, code), true);
  assert.equal(await scope.isBelow(await actorOf('SYSADMIN'), 'ADMIN'), false);
});

test('role tự tạo: quản lý được role có quyền quản trị là tập con của mình, không đụng người cùng role', async () => {
  const keToan = await actorOf('KE_TOAN');
  // CUSTOMER chỉ có quyền tự phục vụ; TECHNICIAN có thêm service.read / category.read.
  assert.equal(await scope.isBelow(keToan, 'CUSTOMER'), true);
  assert.equal(await scope.isBelow(keToan, 'TECHNICIAN'), false, 'KE_TOAN không có service.read của TECHNICIAN');
  assert.equal(await scope.isBelow(keToan, 'KE_TOAN'), false, 'không đụng người cùng role');
  // MANAGER không quản lý được role có quyền phân quyền mà MANAGER không có -> chặn leo thang.
  assert.equal(await scope.isBelow(await actorOf('MANAGER'), 'SYSADMIN'), false);
});

test('assertCanManage ném 403 nếu có role nào không nằm dưới người thao tác', async () => {
  const manager = await actorOf('MANAGER');
  await scope.assertCanManage(manager, ['TECHNICIAN', 'CUSTOMER']);
  await assert.rejects(scope.assertCanManage(manager, ['TECHNICIAN', 'ADMIN']), { status: 403, code: 'FORBIDDEN' });
});
