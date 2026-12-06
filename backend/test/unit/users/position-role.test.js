import test from 'node:test';
import assert from 'node:assert/strict';
import { createUsersService } from '../../../src/modules/users/users.service.js';
import { recordingNotifier } from '../../../src/modules/notifications/notifications.notifier.js';
import { createAccountScope } from '../../../src/modules/roles/account-scope.js';
import { defaultPermissionsForRole } from '../../../src/shared/constants/permissions.js';

/*
 * Chức vụ thuộc role (position.role_id). Đặc tả:
 *  - Gán chức vụ cho nhân sự: chức vụ phải thuộc role của người đó hoặc chưa gắn role -> sai thì 400 POSITION_ROLE_MISMATCH.
 *  - Đổi role: gửi kèm positionId thì kiểm tra theo role MỚI; không gửi mà chức vụ cũ lệch role -> bỏ chức vụ.
 *  - Danh sách chức vụ lọc theo role (gồm cả chức vụ chưa gắn role).
 *  - Không gắn chức vụ vào CUSTOMER; không đổi role của chức vụ khi đang có người role khác giữ nó.
 */
const ROLES = [
  { role_id: '1', role_code: 'CUSTOMER' }, { role_id: '2', role_code: 'TECHNICIAN' },
  { role_id: '3', role_code: 'OFFICE_STAFF' }, { role_id: '4', role_code: 'MANAGER' }, { role_id: '5', role_code: 'ADMIN' },
];
const roleOf = (roleId) => ROLES.find((r) => r.role_id === String(roleId)) ?? null;

function setup() {
  const positions = [
    { position_id: '1', name: 'KTV Điện lạnh', role_id: '2', is_active: true },
    { position_id: '4', name: 'CSKH', role_id: '3', is_active: true },
    { position_id: '5', name: 'Điều phối viên', role_id: null, is_active: true },
    { position_id: '7', name: 'Trưởng phòng', role_id: '4', is_active: true },
    { position_id: '9', name: 'Chức vụ đã ẩn', role_id: '2', is_active: false },
  ];
  const accounts = [
    { user_id: '100', role_id: '5', account_status: 'ACTIVE' }, // ADMIN thao tác
    { user_id: '200', role_id: '2', account_status: 'ACTIVE', position_id: '1' }, // thợ
    { user_id: '300', role_id: '3', account_status: 'ACTIVE', position_id: '5' }, // văn phòng, chức vụ chưa gắn role
  ];
  const writes = [];
  const withRole = (a) => a && { ...a, role: roleOf(a.role_id) };
  const pos = (id) => {
    const p = positions.find((x) => x.position_id === String(id));
    return p && { ...p, role: roleOf(p.role_id) };
  };
  const repository = {
    lockAdminRole: async () => {},
    findAccountForShare: async (id) => withRole(accounts.find((a) => a.user_id === String(id))),
    findAccountForUpdate: async (id) => {
      const a = accounts.find((x) => x.user_id === String(id));
      return a && { ...withRole(a), async update(changes) { Object.assign(a, changes); writes.push(['account', a.user_id, changes]); } };
    },
    findUserById: async (id) => {
      const a = accounts.find((x) => x.user_id === String(id));
      return a && { ...withRole(a), username: 'u' + a.user_id, profile: { position_id: a.position_id ?? null, position: a.position_id ? pos(a.position_id) : null } };
    },
    findRoleById: async (id) => roleOf(id),
    findRoleByCode: async (code) => ROLES.find((r) => r.role_code === code) ?? null,
    findPositionById: async (id) => pos(id) && { ...pos(id), async update(changes) {
      Object.assign(positions.find((x) => x.position_id === String(id)), changes); } },
    listActivePositions: async ({ roleId } = {}) => positions
      .filter((p) => p.is_active && (!roleId || p.role_id === null || p.role_id === String(roleId))).map((p) => pos(p.position_id)),
    listProfilePositionIds: async () => accounts.filter((a) => a.position_id).map((a) => ({ position_id: a.position_id })),
    countHoldersWithOtherRole: async (positionId, roleId) =>
      accounts.filter((a) => a.position_id === String(positionId) && a.role_id !== String(roleId)).length,
    countActiveAdmins: async () => 1,
    updateProfile: async (userId, fields) => {
      const a = accounts.find((x) => x.user_id === String(userId));
      if (fields.position_id !== undefined) a.position_id = fields.position_id === null ? null : String(fields.position_id);
      writes.push(['profile', String(userId), fields]);
      return 1;
    },
    updateRecord: async (record, changes) => record.update(changes),
    createPosition: async (data) => {
      const p = { ...data, position_id: '20', role_id: data.role_id === null ? null : String(data.role_id) };
      positions.push(p);
      return p;
    },
  };
  const accountScope = createAccountScope({ permissionsForRole: async (code) => defaultPermissionsForRole(code) });
  const notifier = recordingNotifier();
  const service = createUsersService({
    models: {}, repository, accountScope,
    database: { transaction: (work) => work({}) },
    sessionService: { logoutAll: async () => 0 },
    notifier,
  });
  return { service, accounts, positions, writes, notifications: notifier.sent };
}

const rejectsWith = (promise, code) => assert.rejects(promise, (error) => error.code === code);

test('gán chức vụ khác role của nhân sự -> 400 POSITION_ROLE_MISMATCH, không ghi gì', async () => {
  const f = setup();
  await rejectsWith(f.service.update('100', '200', { positionId: '4' }), 'POSITION_ROLE_MISMATCH');
  assert.equal(f.accounts[1].position_id, '1');
  assert.equal(f.writes.length, 0);
});

test('gán chức vụ đúng role, hoặc chức vụ chưa gắn role -> được', async () => {
  const f = setup();
  await f.service.update('100', '300', { positionId: '4' }); // CSKH thuộc OFFICE_STAFF
  assert.equal(f.accounts[2].position_id, '4');
  await f.service.update('100', '200', { positionId: '5' }); // Điều phối viên chưa gắn role
  assert.equal(f.accounts[1].position_id, '5');
});

test('chức vụ đã ẩn hoặc không tồn tại -> 400 POSITION_NOT_FOUND', async () => {
  const f = setup();
  await rejectsWith(f.service.update('100', '200', { positionId: '9' }), 'POSITION_NOT_FOUND');
  await rejectsWith(f.service.update('100', '200', { positionId: '999' }), 'POSITION_NOT_FOUND');
});

test('đổi role không kèm chức vụ: chức vụ cũ lệch role mới thì bị bỏ, khớp thì giữ', async () => {
  const f = setup();
  const moved = await f.service.assignRole('100', '200', { roleId: '3' }); // thợ -> văn phòng
  assert.equal(moved.positionCleared, true);
  assert.equal(f.accounts[1].position_id, null);
  assert.equal(f.accounts[1].role_id, '3');

  const kept = await f.service.assignRole('100', '300', { roleId: '4' }); // giữ "Điều phối viên" (chưa gắn role)
  assert.equal(kept.positionCleared, false);
  assert.equal(f.accounts[2].position_id, '5');
});

test('đổi role kèm chức vụ: kiểm tra theo role MỚI; sai thì không đổi gì', async () => {
  const f = setup();
  await rejectsWith(f.service.assignRole('100', '200', { roleId: '3', positionId: '1' }), 'POSITION_ROLE_MISMATCH');
  assert.equal(f.accounts[1].role_id, '2');
  assert.equal(f.accounts[1].position_id, '1');

  const ok = await f.service.assignRole('100', '200', { roleId: '3', positionId: '4' });
  assert.equal(ok.positionCleared, false);
  assert.deepEqual([f.accounts[1].role_id, f.accounts[1].position_id], ['3', '4']);
});

test('danh sách chức vụ lọc theo role (kèm chức vụ chưa gắn role); role lạ -> 400', async () => {
  const f = setup();
  const tech = await f.service.listPositions({ role: 'technician' });
  assert.deepEqual(tech.map((p) => p.id).sort(), [1, 5]);
  assert.deepEqual(tech.find((p) => p.id === 1), {
    id: 1, name: 'KTV Điện lạnh', description: undefined, userCount: 1, defaultSalary: null, roleId: 2, roleCode: 'TECHNICIAN',
  });
  assert.deepEqual((await f.service.listPositions({ roleId: '4' })).map((p) => p.id).sort(), [5, 7]);
  assert.equal((await f.service.listPositions()).length, 4);
  await rejectsWith(f.service.listPositions({ role: 'NOPE' }), 'ROLE_NOT_FOUND');
});

test('tạo/sửa chức vụ: gắn role; không gắn CUSTOMER; không đổi role khi đang có người role khác giữ', async () => {
  const f = setup();
  const created = await f.service.createPosition('100', { name: 'KTV Điện', roleId: '2' });
  assert.equal(created.role_id, '2');
  await rejectsWith(f.service.createPosition('100', { name: 'Khách VIP', roleId: '1' }), 'POSITION_ROLE_INVALID');

  // Điều phối viên đang do 1 người OFFICE_STAFF giữ -> gắn vào MANAGER bị chặn, gắn vào OFFICE_STAFF thì được.
  await rejectsWith(f.service.updatePosition('100', '5', { roleId: '4' }), 'POSITION_IN_USE_BY_OTHER_ROLE');
  assert.equal(f.positions[2].role_id, null);
  await f.service.updatePosition('100', '5', { roleId: '3' });
  assert.equal(f.positions[2].role_id, '3');
  // Bỏ gắn role (null) luôn được.
  await f.service.updatePosition('100', '5', { roleId: null });
  assert.equal(f.positions[2].role_id, null);
});

test('đổi chức vụ người khác -> báo người đó kèm tên chức vụ mới; giữ nguyên chức vụ thì không báo', async () => {
  const f = setup();
  await f.service.update('100', '300', { positionId: '4' });
  await f.service.update('100', '300', { positionId: '4' });
  const sent = f.notifications.filter((n) => n.type === 'ACCOUNT_POSITION_CHANGED');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].userIds, ['300']);
  assert.match(sent[0].title, /CSKH/);
});
