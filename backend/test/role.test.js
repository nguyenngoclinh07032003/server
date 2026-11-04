import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRoleService } from '../src/modules/roles/role.service.js';
import express from 'express';
import { createRoleRoutes, createPermissionRoutes } from '../src/modules/roles/role.routes.js';
import { errorHandler, notFound } from '../src/shared/middlewares/error-handler.js';
import { AppError } from '../src/shared/utils/app-error.js';

test('Roles & Permissions: role list, detail, permission endpoints and update permissions', async (t) => {
  const mockRoles = [
    {
      id: '1', role_id: 1, code: 'OFFICE_STAFF', role_code: 'OFFICE_STAFF',
      name: 'Office Staff', role_name: 'Office Staff', description: 'Nhân viên văn phòng',
      userCount: 10, permissionIds: ['1', '2'], permissions: [], isSystem: false,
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
    { id: '3', permission_id: 3, code: 'role.permission.manage', permission_code: 'role.permission.manage', name: 'Quản trị quyền', module: 'role_permission', description: 'Quản trị quyền' },
  ];

  const fakeRepo = () => ({
    listRolesWithPermissions: async () => mockRoles,
    listAllPermissions: async () => mockPermissions,
    findRoleById: async (id) => mockRoles.find(r => r.id === String(id) || r.role_id === Number(id)) ?? null,
    updateRolePermissions: async (roleId, permissionIds) => {
      const targetRole = mockRoles.find(r => r.id === String(roleId) || r.role_id === Number(roleId));
      if (!targetRole) return null;
      targetRole.permissionIds = permissionIds.map(String);
      return targetRole;
    },
    hasPermission: async (userId, permCode) => {
      if (userId === '7' && permCode === 'role.permission.manage') return true;
      return false;
    },
  });

  const fakeTransaction = async (work) => work({});
  const roleService = createRoleService({ permissionRepository: fakeRepo, transaction: fakeTransaction });
  const staffToken = 'a'.repeat(64);
  const adminToken = 'b'.repeat(64);
  const managerWithPermToken = 'd'.repeat(64);
  const customerToken = 'c'.repeat(64);

  const sessionService = {
    authenticate: async (token) => {
      if (token === adminToken) return { user_id: '1', role: { role_code: 'ADMIN' } };
      if (token === staffToken) return { user_id: '5', role: { role_code: 'TECHNICIAN' } };
      if (token === managerWithPermToken) return { user_id: '7', role: { role_code: 'MANAGER' } };
      if (token === customerToken) return { user_id: '6', role: { role_code: 'CUSTOMER' } };
      throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api/v1/roles', createRoleRoutes(roleService, sessionService, { permissionRepository: fakeRepo }));
  app.use('/api/v1/permissions', createPermissionRoutes(roleService, sessionService));
  app.use(notFound);
  app.use(errorHandler);

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = (path, token = staffToken) =>
    fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const put = (path, body, token = adminToken) =>
    fetch(`${base}${path}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });

  // 0. Không đăng nhập -> 401; CUSTOMER -> 403; ID không phải số -> 400
  for (const path of ['/roles', '/roles/permissions', '/roles/1', '/permissions']) {
    assert.equal((await get(path, null)).status, 401, path);
    assert.equal((await get(path, customerToken)).status, 403, path);
  }
  const badId = await get('/roles/abc');
  assert.equal(badId.status, 400);
  assert.equal((await badId.json()).code, 'VALIDATION_ERROR');

  // 1. GET /roles
  const resRoles = await get('/roles');
  assert.equal(resRoles.status, 200);
  const dataRoles = await resRoles.json();
  assert.equal(dataRoles.success, true);
  assert.equal(dataRoles.code, 'ROLES_LIST');
  assert.ok(Array.isArray(dataRoles.data));

  // 2. GET /roles/permissions
  const resRolePerms = await get('/roles/permissions');
  assert.equal(resRolePerms.status, 200);
  const dataRolePerms = await resRolePerms.json();
  assert.equal(dataRolePerms.success, true);
  assert.equal(dataRolePerms.code, 'ROLE_PERMISSIONS_LIST');
  assert.ok(Array.isArray(dataRolePerms.data));

  // 3. GET /permissions
  const resPerms = await get('/permissions');
  assert.equal(resPerms.status, 200);
  const dataPerms = await resPerms.json();
  assert.equal(dataPerms.code, 'PERMISSIONS_LIST');
  assert.deepEqual(dataPerms.data, mockPermissions);

  // 4. GET /roles/1
  const resRole1 = await get('/roles/1');
  assert.equal(resRole1.status, 200);
  const dataRole1 = await resRole1.json();
  assert.equal(dataRole1.success, true);
  assert.equal(dataRole1.code, 'ROLE_DETAIL');
  assert.equal(dataRole1.data.role_id, 1);

  // 5. PUT /roles/1/permissions - ADMIN cập nhật quyền cho OFFICE_STAFF
  const putRes = await put('/roles/1/permissions', { permissionIds: [1, 2] }, adminToken);
  assert.equal(putRes.status, 200);
  const putData = await putRes.json();
  assert.equal(putData.success, true);
  assert.equal(putData.code, 'ROLE_PERMISSIONS_UPDATED');
  assert.deepEqual(putData.data.permissionIds, ['1', '2']);

  // 6. PUT /roles/1/permissions - TECHNICIAN không có quyền -> 403 FORBIDDEN
  const techPutRes = await put('/roles/1/permissions', { permissionIds: [1] }, staffToken);
  assert.equal(techPutRes.status, 403);
  const techPutData = await techPutRes.json();
  assert.equal(techPutData.code, 'FORBIDDEN');

  // 7. PUT /roles/1/permissions - MANAGER có quyền 'role.permission.manage' -> 200 OK
  const managerPutRes = await put('/roles/1/permissions', { permissionIds: [2] }, managerWithPermToken);
  assert.equal(managerPutRes.status, 200);

  // 8. PUT /roles/2/permissions - Self-lockout bảo vệ: Không cho gỡ 'role.permission.manage' khỏi ADMIN -> 422
  const lockoutRes = await put('/roles/2/permissions', { permissionIds: [1, 2] }, adminToken);
  assert.equal(lockoutRes.status, 422);
  const lockoutData = await lockoutRes.json();
  assert.equal(lockoutData.code, 'ROLE_SELF_LOCKOUT');
});
