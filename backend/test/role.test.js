import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRoleService } from '../src/modules/roles/role.service.js';
import express from 'express';
import { createRoleRoutes, createPermissionRoutes } from '../src/modules/roles/role.routes.js';
import { errorHandler, notFound } from '../src/shared/middlewares/error-handler.js';
import { AppError } from '../src/shared/utils/app-error.js';

test('Roles & Permissions: đọc theo role.read, sửa ma trận cần role.permission.manage', async (t) => {
  const mockRoles = [
    {
      id: '1', role_id: 1, code: 'CUSTOMER', role_code: 'CUSTOMER',
      name: 'Customer', role_name: 'Customer', description: 'Khách hàng',
      userCount: 10, permissionIds: ['1', '2'], permissions: [], isSystem: true,
    },
    {
      id: '2', role_id: 2, code: 'ADMIN', role_code: 'ADMIN',
      name: 'Admin', role_name: 'Admin', description: 'Quản trị viên',
      userCount: 1, permissionIds: ['1', '2', '3'], permissions: [], isSystem: true,
    },
  ];

  const mockPermissions = [
    { id: '1', permission_id: 1, code: 'user.create', permission_code: 'user.create', name: 'Tạo tài khoản', module: 'user_management', description: 'Tạo tài khoản' },
    { id: '2', permission_id: 2, code: 'user.read', permission_code: 'user.read', name: 'Xem tài khoản', module: 'user_management', description: 'Xem tài khoản' },
  ];

  const fakeRepo = () => ({
    listRolesWithPermissions: async () => mockRoles,
    listAllPermissions: async () => mockPermissions,
    findRoleById: async (id) => mockRoles.find(r => r.id === String(id) || r.role_id === Number(id)) ?? null,
  });

  const roleService = createRoleService({ permissionRepository: fakeRepo });
  const staffToken = 'a'.repeat(64);
  const adminToken = 'b'.repeat(64);
  const managerWithPermToken = 'd'.repeat(64);
  const customerToken = 'c'.repeat(64);
  const techToken = 'e'.repeat(64);
  const sessionService = {
    authenticate: async (token) => {
      if (token === adminToken) return { user_id: '1', role: { role_code: 'ADMIN' } };
      if (token === managerWithPermToken) return { user_id: '7', role: { role_code: 'MANAGER' } };
      // Ma trận VPS 17/11/2026: role.read chỉ ADMIN, MANAGER; MANAGER sửa được ma trận quyền.
      if (token === staffToken) return { user_id: '5', role: { role_code: 'MANAGER' } };
      if (token === techToken) return { user_id: '8', role: { role_code: 'TECHNICIAN' } };
      if (token === customerToken) return { user_id: '6', role: { role_code: 'CUSTOMER' } };
      throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api/v1/roles', createRoleRoutes(roleService, sessionService));
  app.use('/api/v1/permissions', createPermissionRoutes(roleService, sessionService));
  app.use(notFound);
  app.use(errorHandler);

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = (path, token = staffToken) =>
    fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const put = (path, body, token) => fetch(`${base}${path}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });

  // 0. Không đăng nhập -> 401; CUSTOMER -> 403; ID không phải số -> 400
  for (const path of ['/roles', '/roles/permissions', '/roles/1', '/permissions']) {
    assert.equal((await get(path, null)).status, 401, path);
    assert.equal((await get(path, customerToken)).status, 403, path);
    assert.equal((await get(path, techToken)).status, 403, path);
  }
  for (const bad of ['abc', '0', '07']) {
    const badId = await get(`/roles/${bad}`);
    assert.equal(badId.status, 400, bad);
    assert.equal((await badId.json()).code, 'VALIDATION_ERROR', bad);
  }

  // 1. GET /roles
  const resRoles = await get(`/roles`);
  assert.equal(resRoles.status, 200);
  const dataRoles = await resRoles.json();
  assert.equal(dataRoles.success, true);
  assert.equal(dataRoles.code, 'ROLES_LIST');
  assert.ok(Array.isArray(dataRoles.data));

  // 2. GET /roles/permissions
  const resRolePerms = await get(`/roles/permissions`);
  assert.equal(resRolePerms.status, 200);
  const dataRolePerms = await resRolePerms.json();
  assert.equal(dataRolePerms.success, true);
  assert.equal(dataRolePerms.code, 'ROLE_PERMISSIONS_LIST');
  assert.ok(Array.isArray(dataRolePerms.data));

  // 3. GET /permissions
  const resPerms = await get(`/permissions`);
  assert.equal(resPerms.status, 200);
  const dataPerms = await resPerms.json();
  assert.equal(dataPerms.code, 'PERMISSIONS_LIST');
  assert.deepEqual(dataPerms.data, mockPermissions);

  // 4. GET /roles/1
  const resRole1 = await get(`/roles/1`);
  assert.equal(resRole1.status, 200);
  const dataRole1 = await resRole1.json();
  assert.equal(dataRole1.success, true);
  assert.equal(dataRole1.code, 'ROLE_DETAIL');
  assert.equal(dataRole1.data.role_id, 1);

  // 5. Sửa ma trận quyền cần role.permission.manage: TECHNICIAN không có -> 403.
  //    ADMIN và MANAGER qua được cửa quyền, body sai khóa (strict) -> 400.
  assert.equal((await put('/roles/1/permissions', { permission_ids: ['1'] }, techToken)).status, 403);
  for (const token of [adminToken, managerWithPermToken]) {
    const badBody = await put('/roles/1/permissions', { permissionIds: [1, 2] }, token);
    assert.equal(badBody.status, 400);
    assert.equal((await badBody.json()).code, 'VALIDATION_ERROR');
  }
  assert.deepEqual(mockRoles[0].permissionIds, ['1', '2']);
});
