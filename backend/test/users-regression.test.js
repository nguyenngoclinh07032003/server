import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { Transaction } from 'sequelize';
import { createUsersRoutes } from '../src/modules/users/users.routes.js';
import { createUsersService } from '../src/modules/users/users.service.js';
import { recordingNotifier, noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { createAccountScope } from '../src/modules/roles/account-scope.js';
import { defaultPermissionsForRole } from '../src/shared/constants/permissions.js';
// Phạm vi theo ma trận quyền mặc định (giống dữ liệu migration seed), không chạm Redis thật.
// Ma trận VPS 17/11/2026 không cấp user.create / user.update / user.role.assign cho MANAGER và có cấp specialty.manage.
// Các test dưới kiểm tra LUẬT PHẠM VI khi một MANAGER được cấp quyền nhân sự nhưng không có specialty.manage.
const MANAGER_HR = [...new Set([...defaultPermissionsForRole('MANAGER'), 'user.create', 'user.update', 'user.role.assign'])]
  .filter((code) => code !== 'specialty.manage');
const accountScope = createAccountScope({
  permissionsForRole: async (code) => (code === 'MANAGER' ? MANAGER_HR : defaultPermissionsForRole(code)),
});
import { errorHandler, notFound } from '../src/shared/middlewares/error-handler.js';
import { verifyPassword } from '../src/shared/utils/password.js';
import { createImageStorage } from '../src/shared/utils/image-storage.js';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

function fixture({ storage, specialtyRepository } = {}) {
  const roles = [{ role_id: '1', role_code: 'ADMIN' }, { role_id: '2', role_code: 'TECHNICIAN' }];
  let accounts = [{ user_id: '1', role_id: '1', account_status: 'ACTIVE', username: 'admin' },
    { user_id: '2', role_id: '2', account_status: 'ACTIVE', username: 'tech' }];
  let profiles = [{ user_id: '1', full_name: 'Admin' }, { user_id: '2', full_name: 'Tech', address: 'Before' }];
  let failProfile = false;
  let failRedis = false;
  const revocations = [];
  const lockCalls = [];
  let sequence = 2;
  const transaction = {};
  const row = source => source ? { ...source,
    role: roles.find(role => role.role_id === String(source.role_id)),
    profile: profiles.find(profile => profile.user_id === source.user_id),
    update: async (changes, options) => { assert.equal(options.transaction, transaction); Object.assign(source, changes); },
  } : null;
  const models = {
    position: {},
    role: {
      findOne: async options => {
        if (options.lock) lockCalls.push(options.lock);
        return roles.find(role => role.role_code === options.where.role_code);
      },
      findByPk: async id => roles.find(role => role.role_id === String(id)),
    },
    user_account: {
      findByPk: async id => row(accounts.find(account => account.user_id === String(id))),
      count: async () => accounts.filter(account => account.role_id === '1' && account.account_status === 'ACTIVE').length,
      create: async (data, options) => {
        assert.equal(options.transaction, transaction);
        const account = { ...data, user_id: String(++sequence) }; accounts.push(account); return row(account);
      },
    },
    user_information: {
      create: async (data, options) => {
        assert.equal(options.transaction, transaction);
        if (failProfile) throw Error('profile insert failed');
        profiles.push(data);
      },
      update: async (data, options) => {
        assert.equal(options.transaction, transaction);
        const profile = profiles.find(value => value.user_id === String(options.where.user_id));
        if (!profile) return [0]; Object.assign(profile, data); return [1];
      },
    },
  };
  const database = { transaction: async work => {
    const saved = structuredClone({ accounts, profiles });
    try { const result = await work(transaction); return result; }
    catch (error) { accounts = saved.accounts; profiles = saved.profiles; throw error; }
  } };
  const sessionService = {
    authenticate: async token => {
      const user = row(accounts.find(value => value.user_id === token[0]));
      if (!user || user.account_status !== 'ACTIVE') throw Object.assign(Error(), { status: 401, code: 'UNAUTHENTICATED' });
      return { user_id: user.user_id, role: { role_code: user.role.role_code } };
    },
    logoutAll: async id => { if (failRedis) throw Error('Redis unavailable'); revocations.push(id); return 2; },
  };
  const notifier = recordingNotifier();
  const service = createUsersService({ models, database, sessionService, accountScope, storage, specialtyRepository, notifier });
  return { transaction, models, service, sessionService, lockCalls, revocations, roles, notifications: notifier.sent,
    accounts: () => accounts, profiles: () => profiles,
    failProfile: () => { failProfile = true; }, failRedis: () => { failRedis = true; },
    secondAdmin: () => { accounts.push({ user_id: '3', role_id: '1', username: 'admin2', account_status: 'ACTIVE' }); },
  };
}

test('MANAGER chỉ xóa mềm OFFICE_STAFF/TECHNICIAN/CUSTOMER, không đụng ADMIN/MANAGER và không đổi trạng thái', async () => {
  const f = fixture();
  f.roles.push({ role_id: '3', role_code: 'MANAGER' });
  f.accounts().push({ user_id: '4', role_id: '3', username: 'manager', account_status: 'ACTIVE' },
    { user_id: '5', role_id: '3', username: 'manager2', account_status: 'ACTIVE' });
  for (const targetId of ['1', '5']) {
    await assert.rejects(f.service.deactivate('4', targetId), { status: 403, code: 'FORBIDDEN' }, targetId);
  }
  await assert.rejects(f.service.deactivate('4', '4'), { status: 409, code: 'CANNOT_LOCK_SELF' });
  await assert.rejects(f.service.updateStatus('4', '2', { isActive: false }), { status: 403 });
  assert.deepEqual(f.revocations, []);
  await f.service.deactivate('4', '2');
  assert.equal(f.accounts().find(account => account.user_id === '2').account_status, 'LOCKED');
  assert.deepEqual(f.revocations, ['2']);
});

test('MANAGER tạo tài khoản và gán vai trò chỉ trong OFFICE_STAFF/TECHNICIAN/CUSTOMER', async () => {
  const f = fixture();
  f.roles.push({ role_id: '3', role_code: 'MANAGER' }, { role_id: '4', role_code: 'CUSTOMER' });
  f.accounts().push({ user_id: '9', role_id: '3', username: 'manager', account_status: 'ACTIVE' });
  const input = username => ({ username, email: username + '@example.test', password: 'Password123!' });
  for (const roleId of [1, 3]) {
    await assert.rejects(f.service.create('9', { ...input('blocked' + roleId), roleIds: [roleId] }), { status: 403 });
  }
  const created = await f.service.create('9', input('new_tech'));
  assert.equal(created.roles[0].name, 'TECHNICIAN');
  const customer = await f.service.create('9', { ...input('new_customer'), roleIds: [4] });
  assert.equal(customer.roles[0].name, 'CUSTOMER');
  // Không nâng lên ADMIN/MANAGER, không đổi role của ADMIN/MANAGER.
  for (const [userId, roleId] of [['2', 1], ['2', 3], ['1', 2], ['9', 2]]) {
    await assert.rejects(f.service.assignRole('9', userId, { roleId }), { status: 403 }, `${userId}->${roleId}`);
  }
  assert.equal(f.accounts().find(account => account.user_id === '2').role_id, '2');
  await f.service.assignRole('9', '2', { roleId: 4 });
  assert.equal(f.accounts().find(account => account.user_id === '2').role_id, '4');
  assert.deepEqual(f.revocations, ['2']);
});

test('password reset hashes password, revokes actual sessions and rolls back on Redis failure', async () => {
  const f = fixture();
  const result = await f.service.resetPassword('1', '2', { password: 'NewPassword123!' });
  assert.equal(result.revokedSessions, 2);
  assert.deepEqual(f.revocations, ['2']);
  const hash = f.accounts()[1].password_hash;
  assert.equal(await verifyPassword('NewPassword123!', hash), true);
  f.failRedis();
  await assert.rejects(f.service.resetPassword('1', '2', { password: 'AnotherPassword!' }));
  assert.equal(f.accounts()[1].password_hash, hash);
  await assert.rejects(f.service.resetPassword('1', '2', { password: 'short' }), { status: 400 });
});

test('last active ADMIN cannot be demoted; a second ADMIN allows changes', async () => {
  const f = fixture();
  await assert.rejects(f.service.assignRole('1', '1', { roleId: 2 }), { status: 409, code: 'LAST_ADMIN_PROTECTED' });
  assert.ok(f.lockCalls.includes(Transaction.LOCK.NO_KEY_UPDATE));
  assert.equal(f.accounts()[0].role_id, '1');
  assert.deepEqual(f.revocations, []);
  f.secondAdmin();
  await f.service.assignRole('1', '1', { roleId: 2 });
  assert.deepEqual(f.revocations, ['1']);
});

test('ADMIN cannot lock or soft-delete itself; another ADMIN can', async () => {
  for (const action of [(f, actor) => f.service.updateStatus(actor, '1', { isActive: false }),
    (f, actor) => f.service.deactivate(actor, '1')]) {
    const f = fixture();
    f.secondAdmin();
    await assert.rejects(action(f, '1'), { status: 409, code: 'CANNOT_LOCK_SELF' });
    assert.equal(f.accounts()[0].account_status, 'ACTIVE');
    assert.deepEqual(f.revocations, []);
    await action(f, '3');
    assert.equal(f.accounts()[0].account_status, 'LOCKED');
    assert.deepEqual(f.revocations, ['1']);
  }
});

test('account creation is rolled back if the profile insert fails', async () => {
  const f = fixture(); f.failProfile();
  await assert.rejects(f.service.create('1', { username: 'newperson', email: 'new@example.test', password: 'NewPassword123!' }));
  assert.equal(f.accounts().length, 2);
  assert.equal(f.profiles().length, 2);
});

test('self profile routes use authenticated ID, prevent privilege edits and require login', async () => {
  const f = fixture();
  const app = express(); app.use(express.json());
  app.use('/users', createUsersRoutes(f.sessionService, { models: f.models, service: f.service }));
  app.use(notFound); app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/users`;
  const headers = { Authorization: 'Bearer ' + '2'.repeat(64), 'Content-Type': 'application/json' };
  try {
    assert.equal((await fetch(base + '/me')).status, 401);
    const me = await fetch(base + '/me', { headers });
    assert.equal(me.status, 200); assert.equal((await me.json()).id, 2);
    const updated = await fetch(base + '/me', { method: 'PATCH', headers,
      body: JSON.stringify({ profile: { phone: '0900000001', avatarUrl: 'avatars/me.png', address: 'After' } }) });
    assert.equal(updated.status, 200);
    const body = await updated.json();
    assert.equal(body.profile.address, 'After'); assert.equal(body.profile.avatarUrl, 'avatars/me.png');
    assert.equal(f.profiles()[0].full_name, 'Admin');
    assert.equal((await fetch(base + '/me', { method: 'PATCH', headers,
      body: JSON.stringify({ roleId: 1, profile: { address: 'Bad' } }) })).status, 400);
    assert.equal((await fetch(base + '/1', { headers })).status, 403);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('employmentStatus filter requires matching profiles while unfiltered list retains optional profiles', async () => {
  const f = fixture(); let options;
  f.models.user_account.findAndCountAll = async input => { options = input; return { count: 0, rows: [] }; };
  const app = express();
  app.use('/users', createUsersRoutes(f.sessionService, { models: f.models, service: f.service }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/users`;
  const headers = { Authorization: 'Bearer ' + '1'.repeat(64) };
  try {
    assert.equal((await fetch(base + '?employmentStatus=on_leave', { headers })).status, 200);
    assert.equal(options.include[1].required, true);
    assert.equal(options.include[1].where.employment_status, 'on_leave');
    assert.equal((await fetch(base, { headers })).status, 200);
    assert.equal(options.include[1].required, false);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('own avatar accepts http(s) URLs or storage keys and rejects script URLs', async () => {
  const f = fixture();
  for (const avatarUrl of ['javascript:alert(1)', 'java\nscript:alert(1)', ' JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>', '//evil.example/a.png']) {
    await assert.rejects(f.service.updateMe('2', { profile: { avatarUrl } }), { status: 400 }, JSON.stringify(avatarUrl));
  }
  for (const avatarUrl of ['https://cdn.example.test/a.png', 'avatars/2.png']) {
    const result = await f.service.updateMe('2', { profile: { avatarUrl } });
    assert.equal(result.profile.avatarUrl, avatarUrl);
  }
  const cleared = await f.service.updateMe('2', { profile: { avatarUrl: null } });
  assert.equal(cleared.profile.avatarUrl, null);
});

test('MANAGER sees customer ID card/bank as null and staff values masked; ADMIN sees all', async () => {
  const sensitive = { id_card_number: '012345678901', bank_account: '123456789', bank_name: 'VCB' };
  const users = [
    { user_id: '1', username: 'admin', account_status: 'ACTIVE', created_at: '2026-11-01T00:00:00.000Z', role: { role_id: '1', role_code: 'ADMIN' }, profile: {} },
    { user_id: '2', username: 'manager', account_status: 'ACTIVE', created_at: '2026-11-01T00:00:00.000Z', role: { role_id: '2', role_code: 'MANAGER' }, profile: {} },
    { user_id: '3', username: 'cust', account_status: 'ACTIVE', created_at: '2026-11-01T00:00:00.000Z', role: { role_id: '3', role_code: 'CUSTOMER' }, profile: { ...sensitive } },
    { user_id: '4', username: 'tech', account_status: 'ACTIVE', created_at: '2026-11-01T00:00:00.000Z', role: { role_id: '4', role_code: 'TECHNICIAN' }, profile: { ...sensitive } },
  ];
  const models = { user_information: {}, position: {}, role: {}, user_account: {
    findByPk: async id => users.find(user => user.user_id === String(id)) ?? null,
    findAndCountAll: async () => ({ count: users.length, rows: users }),
  } };
  const sessionService = { authenticate: async token => {
    const user = users.find(value => value.user_id === token[0]);
    return { user_id: user.user_id, role: { role_code: user.role.role_code } };
  } };
  const app = express();
  app.use('/users', createUsersRoutes(sessionService, { models, service: createUsersService({ models, accountScope, notifier: noopNotifier }) }));
  app.use(notFound); app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const get = (path, userId) => fetch(`http://127.0.0.1:${server.address().port}/users${path}`,
    { headers: { Authorization: `Bearer ${userId}${'0'.repeat(63)}` } }).then(response => response.json());
  try {
    // Danh sách không trả hồ sơ (kể cả CCCD/ngân hàng) cho bất kỳ vai trò nào; hồ sơ chỉ có ở API chi tiết.
    for (const viewer of ['1', '2']) {
      const list = await get('/', viewer);
      for (const item of [...list.items, ...list.data.items]) {
        assert.deepEqual(Object.keys(item).sort(), ['createdAt', 'email', 'employeeCode', 'fullName', 'id',
          'isActive', 'lastLoginAt', 'phone', 'roles', 'username']);
      }
    }
    const managerCustomer = (await get('/3', '2')).profile;
    assert.deepEqual([managerCustomer.idCardNumber, managerCustomer.bankAccount, managerCustomer.bankName], [null, null, null]);
    const managerStaff = (await get('/4', '2')).profile;
    assert.deepEqual([managerStaff.idCardNumber, managerStaff.bankAccount, managerStaff.bankName],
      ['********8901', '*****6789', 'VCB']);
    assert.equal((await get('/4', '1')).profile.bankAccount, '123456789');
    assert.equal((await get('/3', '2')).profile.idCardNumber, null);
    assert.equal((await get('/3', '1')).profile.idCardNumber, '012345678901');
    assert.equal((await get('/3', '1')).profile.bankName, 'VCB');
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
});

test('ADMIN user and position edits validate input, use a transaction and keep response shapes', async () => {
  const f = fixture();
  const positions = [{ position_id: '7', name: 'Kỹ thuật viên', description: null, default_salary: null, is_active: true }];
  Object.assign(f.models.position, {
    findByPk: async (id, options) => {
      assert.ok(options?.transaction);
      const position = positions.find(value => value.position_id === String(id));
      return position && { ...position, async update(changes) { Object.assign(position, changes); Object.assign(this, changes); } };
    },
    create: async (data, options) => {
      assert.ok(options?.transaction);
      const position = { ...data, position_id: String(positions.length + 7) }; positions.push(position); return position;
    },
  });
  f.models.user_information.count = async () => 0;
  const app = express(); app.use(express.json());
  app.use('/users', createUsersRoutes(f.sessionService, { models: f.models, service: f.service }));
  app.use(notFound); app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/users`;
  const headers = { Authorization: 'Bearer ' + '1'.repeat(64), 'Content-Type': 'application/json' };
  const send = (method, path, body) => fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
  try {
    // Dữ liệu sai kiểu không được gây lỗi 500.
    for (const body of [{ email: 123 }, { email: 'not-an-email' }, { hireDate: 'tomorrow' },
      { positionId: 'abc' }, { profile: { phone: 5 } }, { fullName: 'x'.repeat(201) }]) {
      assert.equal((await send('PATCH', '/2', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await send('PATCH', '/abc', { fullName: 'A' })).status, 400);
    assert.equal((await send('PATCH', '/2', { positionId: 99 })).status, 400);
    assert.equal((await send('GET', '/abc')).status, 400);
    assert.equal((await send('GET', '?search=a&search=b')).status, 400);
    assert.equal((await send('GET', '?roleId=abc')).status, 400);

    // Hợp lệ: chuẩn hóa email, chuỗi rỗng -> null/username như trước, bỏ qua trường lạ.
    const updated = await send('PATCH', '/2', { email: ' New@Example.TEST ', fullName: '', hireDate: '',
      positionId: '7', roles: [{ id: 1 }], profile: { bankName: '', address: 'Sau' } });
    assert.equal(updated.status, 200);
    const user = await updated.json();
    assert.equal(user.email, 'new@example.test');
    assert.equal(user.fullName, 'tech');
    assert.equal(user.profile.address, 'Sau');
    assert.equal(f.accounts()[1].role_id, '2');

    for (const body of [{ name: 123 }, { name: '   ' }, { name: 'A', defaultSalary: 'abc' }, { name: 'A', defaultSalary: -1 }]) {
      assert.equal((await send('POST', '/positions', body)).status, 400, JSON.stringify(body));
    }
    const created = await send('POST', '/positions', { name: ' Thợ điện ', defaultSalary: '8000000' });
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(),
      { id: 8, name: 'Thợ điện', description: null, userCount: 0, defaultSalary: '8000000', roleId: null, roleCode: null });
    assert.equal((await send('PATCH', '/positions/7', { name: 5 })).status, 400);
    assert.equal((await send('PATCH', '/positions/abc', { name: 'B' })).status, 400);
    const patched = await send('PATCH', '/positions/7', { description: 'Sửa điện nước' });
    assert.equal(patched.status, 200);
    assert.equal((await patched.json()).description, 'Sửa điện nước');
    assert.equal((await send('DELETE', '/positions/abc')).status, 400);
    assert.equal((await send('DELETE', '/positions/7')).status, 204);
    assert.equal(positions[0].is_active, false);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('Avatar: tạo/sửa tài khoản và /me nhận ảnh multipart, cắt vuông 512, thay/xóa thì xóa file cũ, lỗi không để lại file', async () => {
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'hrmss-avatar-'));
  const f = fixture({ storage: createImageStorage({ rootDir: uploadDir }) });
  f.roles.push({ role_id: '3', role_code: 'MANAGER' });
  f.accounts().push({ user_id: '9', role_id: '3', username: 'manager', account_status: 'ACTIVE' });
  const app = express(); app.use(express.json());
  app.use('/users', createUsersRoutes(f.sessionService, { models: f.models, service: f.service }));
  app.use(notFound); app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/users`;
  const auth = userId => ({ Authorization: 'Bearer ' + userId.repeat(64) });
  const send = async (urlPath, { method = 'POST', as = '1', data, avatar } = {}) => {
    const form = new FormData();
    if (data !== undefined) form.append('data', typeof data === 'string' ? data : JSON.stringify(data));
    if (avatar) form.append('avatar', new Blob([avatar], { type: 'image/png' }), 'avatar.png');
    const response = await fetch(base + urlPath, { method, headers: auth(as), body: form });
    return { status: response.status, body: await response.json() };
  };
  const sendJson = async (urlPath, body, as = '1') => {
    const response = await fetch(base + urlPath, { method: 'PATCH', headers: { ...auth(as), 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const fileOf = url => path.join(uploadDir, ...url.replace('/api/v1/media/', '').split('/'));
  const countFiles = () => existsSync(uploadDir) ? readdirSync(uploadDir, { recursive: true }).filter(name => name.endsWith('.webp')).length : 0;
  const avatarUrl = /^\/api\/v1\/media\/avatars\/\d+\/[0-9a-f-]{36}\.webp$/;
  const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 30, g: 120, b: 200 } } }).png().toBuffer();
  try {
    // Tạo tài khoản kèm avatar: ảnh cắt vuông 512x512, lưu theo user_id mới.
    const created = await send('', { data: { username: 'newtech', email: 'newtech@example.test', password: 'Password123!' }, avatar: png });
    assert.equal(created.status, 201);
    assert.match(created.body.profile.avatarUrl, avatarUrl);
    assert.ok(created.body.profile.avatarUrl.includes(`/avatars/${created.body.id}/`));
    // Đọc vào buffer: sharp(path) giữ file mở trên Windows, làm rmSync cuối test lỗi EBUSY.
    const meta = await sharp(readFileSync(fileOf(created.body.profile.avatarUrl))).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 512, 512]);

    // Ảnh giả / data sai: không tạo tài khoản, không để lại file.
    const before = { files: countFiles(), accounts: f.accounts().length };
    assert.equal((await send('', { data: { username: 'fake', email: 'fake@example.test', password: 'Password123!' },
      avatar: Buffer.from('không phải ảnh') })).status, 415);
    assert.equal((await send('', { data: '{bad', avatar: png })).status, 400);
    assert.deepEqual({ files: countFiles(), accounts: f.accounts().length }, before);

    // ADMIN đổi avatar: ảnh mới thay ảnh cũ, file cũ bị xóa sau khi lưu.
    const first = await send('/2', { method: 'PATCH', avatar: png });
    assert.equal(first.status, 200);
    const firstUrl = first.body.profile.avatarUrl;
    assert.match(firstUrl, avatarUrl);
    const second = await send('/2', { method: 'PATCH', data: { profile: { address: 'Mới' } }, avatar: png });
    assert.equal(second.status, 200);
    assert.equal(second.body.profile.address, 'Mới');
    assert.notEqual(second.body.profile.avatarUrl, firstUrl);
    assert.equal(existsSync(fileOf(firstUrl)), false);
    assert.equal(existsSync(fileOf(second.body.profile.avatarUrl)), true);
    // FE gửi lại nguyên avatarUrl thì không đổi gì; null thì xóa avatar và file.
    const echoed = await sendJson('/2', { profile: { avatarUrl: second.body.profile.avatarUrl, phone: '0911' } });
    assert.equal(echoed.body.profile.avatarUrl, second.body.profile.avatarUrl);
    const removed = await sendJson('/2', { profile: { avatarUrl: null } });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.profile.avatarUrl, null);
    assert.equal(existsSync(fileOf(second.body.profile.avatarUrl)), false);

    // MANAGER không đổi được avatar của ADMIN; không để lại file.
    const filesBefore = countFiles();
    assert.equal((await send('/1', { method: 'PATCH', as: '9', avatar: png })).status, 403);
    assert.equal(countFiles(), filesBefore);

    // /me: chỉ gửi ảnh (không có "data") là đủ; gửi lại URL cũ kèm trường khác không làm mất ảnh.
    const me = await send('/me', { method: 'PATCH', as: '2', avatar: png });
    assert.equal(me.status, 200);
    assert.match(me.body.profile.avatarUrl, avatarUrl);
    const meEcho = await sendJson('/me', { profile: { avatarUrl: me.body.profile.avatarUrl, address: 'Nhà' } }, '2');
    assert.equal(meEcho.status, 200);
    assert.equal(meEcho.body.profile.avatarUrl, me.body.profile.avatarUrl);
    assert.equal((await sendJson('/me', {}, '2')).status, 400);
    assert.equal((await send('/me', { method: 'PATCH', as: '2', data: '[1]' })).status, 400);

    // Tạo tài khoản lỗi sau khi đã ghi avatar (ghi hồ sơ thất bại): rollback và xóa file vừa ghi.
    f.failProfile();
    const filesBeforeFailure = countFiles();
    assert.equal((await send('', { data: { username: 'broken', email: 'broken@example.test', password: 'Password123!' }, avatar: png })).status, 500);
    assert.equal(countFiles(), filesBeforeFailure);
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    rmSync(uploadDir, { recursive: true, force: true });
  }
});

test('Tạo/sửa thợ kèm categoryIds: ghi technician_specialty cùng transaction, chỉ cho TECHNICIAN, cần specialty.manage', async () => {
  const categories = { 1: true, 2: true, 3: false };
  let links = [];
  let tx;
  // Repository chuyên môn giả: kiểm tra đúng transaction của tạo/sửa tài khoản.
  const specialtyRepository = (transaction) => {
    assert.equal(transaction, tx);
    return {
      listSpecialties: async (id) => links.filter((l) => l.technician_id === id),
      findCategoriesForAssignment: async (ids) => ids.filter((id) => id in categories).map((id) => ({ category_id: id, is_active: categories[id] })),
      removeSpecialties: async (id, ids) => { links = links.filter((l) => !(l.technician_id === id && ids.includes(String(l.category_id)))); },
      addSpecialties: async (id, ids, by) => { links.push(...ids.map((c) => ({ technician_id: id, category_id: c, maintained_by: by }))); },
    };
  };
  const f = fixture({ specialtyRepository });
  tx = f.transaction;
  f.roles.push({ role_id: '3', role_code: 'MANAGER' });
  f.accounts().push({ user_id: '9', role_id: '3', username: 'manager', account_status: 'ACTIVE' });
  const ids = (userId) => links.filter((l) => l.technician_id === userId).map((l) => String(l.category_id)).sort();
  const input = (username, extra) => ({ username, email: username + '@example.test', password: 'Password123!', roleIds: ['2'], ...extra });

  // Tạo thợ với nhiều chuyên môn (ID trùng được gộp), người gán = ADMIN đang thao tác.
  const created = await f.service.create('1', input('tech2', { categoryIds: ['1', 2, '2'] }));
  const techId = String(created.id);
  assert.deepEqual(ids(techId), ['1', '2']);
  assert.ok(links.every((l) => l.maintained_by === '1'));

  // Sửa: thay toàn bộ; không gửi = giữ nguyên; [] = bỏ hết.
  await f.service.update('1', techId, { categoryIds: ['2'] });
  assert.deepEqual(ids(techId), ['2']);
  await f.service.update('1', techId, { fullName: 'Thợ 2' });
  assert.deepEqual(ids(techId), ['2']);
  await f.service.update('1', techId, { categoryIds: [] });
  assert.deepEqual(ids(techId), []);

  // Không phải thợ -> 400; danh mục tắt / không tồn tại -> lỗi và không tạo tài khoản.
  await assert.rejects(f.service.update('1', '1', { categoryIds: ['1'] }), { status: 400, code: 'NOT_TECHNICIAN' });
  const before = f.accounts().length;
  await assert.rejects(f.service.create('1', input('tech3', { categoryIds: ['3'] })), { status: 400, code: 'CATEGORY_INACTIVE' });
  await assert.rejects(f.service.create('1', input('tech4', { categoryIds: ['99'] })), { status: 404, code: 'CATEGORY_NOT_FOUND' });
  assert.equal(f.accounts().length, before);

  // MANAGER tạo được thợ nhưng không có specialty.manage -> không gán chuyên môn được.
  await assert.rejects(f.service.create('9', input('tech5', { categoryIds: ['1'] })), { status: 403 });
  await f.service.create('9', input('tech6'));
});

test('Thông báo tài khoản: mở khóa, ADMIN đặt lại mật khẩu, đổi vai trò gửi cho đúng người; khóa thì không báo', async () => {
  const f = fixture();
  const sentTo = (type) => f.notifications.filter((n) => n.type === type).map((n) => n.userIds);
  // Khóa: người bị khóa bị đăng xuất ngay nên không gửi thông báo.
  await f.service.updateStatus('1', '2', { isActive: false });
  assert.equal(f.notifications.length, 0);
  // Mở lại -> báo người được mở; mở tài khoản đang ACTIVE thì không báo lại.
  await f.service.updateStatus('1', '2', { isActive: true });
  await f.service.updateStatus('1', '2', { isActive: true });
  assert.deepEqual(sentTo('ACCOUNT_UNLOCKED'), [['2']]);
  // ADMIN đặt lại mật khẩu người khác -> cảnh báo bảo mật cho người đó.
  await f.service.resetPassword('1', '2', { password: 'NewPassword123!' });
  assert.deepEqual(sentTo('PASSWORD_RESET_BY_ADMIN'), [['2']]);
  // Đổi vai trò -> báo người được đổi (kèm tên vai trò mới).
  f.roles.push({ role_id: '4', role_code: 'CUSTOMER', role_name: 'Khách hàng' });
  await f.service.assignRole('1', '2', { roleId: 4 });
  const changed = f.notifications.find((n) => n.type === 'ACCOUNT_ROLE_CHANGED');
  assert.deepEqual(changed.userIds, ['2']);
  assert.match(changed.title, /Khách hàng/);
});
