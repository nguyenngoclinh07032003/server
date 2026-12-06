import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoleService } from '../../../src/modules/roles/role.service.js';
import { recordingNotifier } from '../../../src/modules/notifications/notifications.notifier.js';

// Danh mục quyền giả: id -> code.
const CATALOG = {
  1: 'role.read', 2: 'role.permission.manage', 3: 'service.manage', 4: 'visit.update.assigned', 5: 'permission.read',
};

function role(id, code, permissionIds, userCount = 0) {
  return {
    role_id: Number(id), role_code: code, role_name: code, userCount,
    permissions: permissionIds.map((pid) => ({ id: String(pid), code: CATALOG[pid] })),
  };
}

/** Dựng service với repo/transaction/cache giả; trả thêm nhật ký để kiểm tra. */
function setup({ roles, holders = 0, invalidateFails = false } = {}) {
  const state = { writes: [], invalidated: [], deleted: [], rolledBack: false };
  const byId = new Map(roles.map((r) => [String(r.role_id), r]));
  const permissionRepository = () => ({ findRoleById: async (id) => byId.get(String(id)) ?? null });
  const roleRepository = () => ({
    findRoleById: async (id) => byId.get(String(id)) ?? null,
    findExistingPermissionIds: async (ids) => ids.filter((id) => CATALOG[id]),
    findPermissionCodesByIds: async (ids) => ids.map((id) => CATALOG[id]).filter(Boolean),
    replacePermissions: async (id, ids) => { state.writes.push([id, ids]); return { added: ids.length, removed: 0 }; },
    countUsers: async () => holders,
    deleteRole: async (id) => state.deleted.push(id),
    insertRole: async () => '99',
  });
  const transaction = async (work) => {
    try {
      return await work({});
    } catch (error) {
      state.rolledBack = true;
      throw error;
    }
  };
  const accessControl = {
    invalidateRole: async (code) => {
      if (invalidateFails) throw new Error('redis down');
      state.invalidated.push(code);
    },
  };
  const notifier = recordingNotifier();
  state.notifications = notifier.sent;
  const service = createRoleService({ permissionRepository, roleRepository, transaction, accessControl, notifier });
  return { service, state };
}

const actor = (roleCode, codes) => ({ userId: '1', roleCode, permissions: new Set(codes) });
const admin = actor('ADMIN', ['role.read', 'role.permission.manage', 'service.manage', 'permission.read']);

test('ADMIN tự sửa được ma trận quyền của ADMIN khi vẫn giữ đủ quyền vào màn hình phân quyền', async () => {
  const { service, state } = setup({ roles: [role(5, 'ADMIN', [1, 2, 5])] });
  const updated = await service.setPermissions(admin, '5', { permission_ids: ['1', '2', '5', '3'] });
  assert.deepEqual(state.writes, [['5', ['1', '2', '5', '3']]]);
  assert.equal(updated.permissions_locked, false, 'ADMIN xem cột ADMIN là mở');
});

test('ADMIN không tự gỡ được role.read / permission.read / role.permission.manage khỏi chính role ADMIN', async () => {
  for (const [removed, keep] of [['role.read', ['2', '5']], ['permission.read', ['1', '2']], ['role.permission.manage', ['1', '5']]]) {
    const { service, state } = setup({ roles: [role(5, 'ADMIN', [1, 2, 5])] });
    await assert.rejects(service.setPermissions(admin, '5', { permission_ids: keep }),
      (error) => error.code === 'ROLE_SELF_LOCKOUT' && error.message.includes(removed));
    assert.equal(state.writes.length, 0);
  }
});

test('role khác (dù có role.permission.manage) không sửa được ma trận ADMIN và thấy cột ADMIN bị khóa', async () => {
  const manager = actor('MANAGER', ['role.read', 'role.permission.manage', 'permission.read']);
  const { service, state } = setup({ roles: [role(5, 'ADMIN', [1, 2, 5])] });
  await assert.rejects(service.setPermissions(manager, '5', { permission_ids: ['1', '2', '5'] }), { code: 'ROLE_PERMISSIONS_LOCKED' });
  assert.equal(state.writes.length, 0);
  assert.equal((await service.getRoleDetail('5', manager)).permissions_locked, true);
  assert.equal((await service.getRoleDetail('5', admin)).permissions_locked, false);
});

test('chống tự khóa cửa: không gỡ role.permission.manage khỏi role mình đang giữ', async () => {
  const { service, state } = setup({ roles: [role(10, 'SYSADMIN', [1, 2])] });
  const me = actor('SYSADMIN', ['role.read', 'role.permission.manage']);
  await assert.rejects(service.setPermissions(me, '10', { permission_ids: ['1'] }), { code: 'ROLE_SELF_LOCKOUT' });
  assert.equal(state.writes.length, 0);
  // Gỡ quyền đó khỏi role NGƯỜI KHÁC thì là việc bình thường.
  const other = setup({ roles: [role(11, 'KE_TOAN', [1, 2])] });
  await other.service.setPermissions(me, '11', { permission_ids: ['1'] });
  assert.deepEqual(other.state.writes, [['11', ['1']]]);
});

test('chống leo thang: không cấp thêm quyền mình không có; giữ nguyên quyền cũ thì được', async () => {
  const me = actor('SYSADMIN', ['role.read', 'role.permission.manage']);
  const { service, state } = setup({ roles: [role(11, 'KE_TOAN', [4])] });
  await assert.rejects(service.setPermissions(me, '11', { permission_ids: ['4', '3'] }), { code: 'PERMISSION_ESCALATION' });
  assert.equal(state.writes.length, 0);
  // Quyền 4 role đang có sẵn (dù actor không có) vẫn lưu lại được.
  await service.setPermissions(me, '11', { permission_ids: ['4', '1'] });
  assert.deepEqual(state.writes, [['11', ['4', '1']]]);
});

test('quyền không tồn tại -> 404 và không ghi gì', async () => {
  const { service, state } = setup({ roles: [role(11, 'KE_TOAN', [])] });
  await assert.rejects(service.setPermissions(admin, '11', { permission_ids: ['777'] }), { code: 'PERMISSION_NOT_FOUND' });
  assert.equal(state.writes.length, 0);
});

test('đổi ma trận xóa cache của role; Redis lỗi thì rollback transaction', async () => {
  const ok = setup({ roles: [role(3, 'OFFICE_STAFF', [1])] });
  await ok.service.setPermissions(admin, '3', { permission_ids: ['1', '3'] });
  // Một lần trong transaction, một lần sau commit (chặn đua đọc-ghi cache).
  assert.deepEqual(ok.state.invalidated, ['OFFICE_STAFF', 'OFFICE_STAFF']);

  const down = setup({ roles: [role(3, 'OFFICE_STAFF', [1])], invalidateFails: true });
  await assert.rejects(down.service.setPermissions(admin, '3', { permission_ids: ['1', '3'] }), /redis down/);
  assert.equal(down.state.rolledBack, true);
});

test('xóa role: chặn 5 role hệ thống và role còn người giữ', async () => {
  for (const code of ['CUSTOMER', 'TECHNICIAN', 'OFFICE_STAFF', 'MANAGER', 'ADMIN']) {
    const { service } = setup({ roles: [role(1, code, [])] });
    await assert.rejects(service.deleteRole(admin, '1'), { code: 'ROLE_IS_SYSTEM' });
  }
  const busy = setup({ roles: [role(12, 'KE_TOAN', [])], holders: 3 });
  await assert.rejects(busy.service.deleteRole(admin, '12'), { code: 'ROLE_HAS_USERS' });
  assert.equal(busy.state.deleted.length, 0);

  const free = setup({ roles: [role(12, 'KE_TOAN', [])] });
  assert.deepEqual(await free.service.deleteRole(admin, '12'), { role_id: '12', deleted: true });
  assert.deepEqual(free.state.deleted, ['12']);
});

test('tạo role: mã chuẩn hóa in hoa, chống leo thang, validate strict', async () => {
  const me = actor('SYSADMIN', ['role.read']);
  const { service } = setup({ roles: [role(99, 'KE_TOAN', [1])] });
  await assert.rejects(service.createRole(me, { role_code: 'ke_toan', role_name: 'Kế toán', permission_ids: ['3'] }),
    { code: 'PERMISSION_ESCALATION' });
  await assert.rejects(service.createRole(admin, { role_code: '1BAD', role_name: 'x' }), { code: 'VALIDATION_ERROR' });
  await assert.rejects(service.createRole(admin, { role_code: 'OK_CODE', role_name: 'x', is_internal: false }),
    { code: 'VALIDATION_ERROR' });
  const created = await service.createRole(admin, { role_code: 'ke_toan', role_name: 'Kế toán', permission_ids: ['1'] });
  assert.equal(created.role_code, 'KE_TOAN');
  assert.equal(created.is_system, false);
});

test('đổi ma trận quyền: báo cho người giữ role (trừ người sửa), liệt kê quyền thêm / gỡ; không đổi gì thì không báo', async () => {
  const { service, state } = setup({ roles: [role(7, 'MANAGER', [1, 3])] });
  await service.setPermissions(admin, '7', { permission_ids: ['1', '5'] });
  assert.equal(state.notifications.length, 1);
  const [n] = state.notifications;
  assert.equal(n.to, 'role');
  assert.equal(n.roleId, '7');
  assert.equal(n.except, '1', 'không báo cho chính người sửa');
  assert.equal(n.type, 'ROLE_PERMISSIONS_CHANGED');
  assert.match(n.body, /Được cấp: permission\.read/);
  assert.match(n.body, /Bị gỡ: service\.manage/);

  const same = setup({ roles: [role(7, 'MANAGER', [1, 3])] });
  await same.service.setPermissions(admin, '7', { permission_ids: ['3', '1'] });
  assert.equal(same.state.notifications.length, 0, 'lưu lại ma trận y hệt thì không báo');
});
