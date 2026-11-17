import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import { once } from 'node:events';
import {
  DEFAULT_GRANTS,
  PERMISSIONS,
  defaultPermissionsForRole,
} from '../src/shared/constants/permissions.js';
import { requirePermission } from '../src/shared/middlewares/authorize.js';
import { authenticate } from '../src/shared/middlewares/authenticate.js';
import { errorHandler } from '../src/shared/middlewares/error-handler.js';

// database/seed.sql: phần dữ liệu mặc định (baseline) + phần RBAC (20261114_rbac_dynamic_menu, gộp từ migration cũ).
const seed = readFileSync(new URL('../../database/seed.sql', import.meta.url), 'utf8');
const rbacStart = seed.indexOf('-- PHẦN 2: 20261114_rbac_dynamic_menu');
assert.ok(rbacStart > 0, 'database/seed.sql thiếu phần 20261114_rbac_dynamic_menu');
const baseline = seed.slice(0, rbacStart);
const migration = seed.slice(rbacStart);

test('migration seed khớp đúng ma trận DEFAULT_GRANTS trong code (không thừa, không thiếu)', () => {
  const block = migration.slice(migration.indexOf('FROM (VALUES'), migration.indexOf(') AS g(role_code'));
  const seeded = [...block.matchAll(/\('([A-Z_]+)', '([a-z.]+)'\)/g)].map(([, role, code]) => `${role}:${code}`).sort();
  const expected = Object.entries(DEFAULT_GRANTS).flatMap(([code, roles]) => roles.map((role) => `${role}:${code}`)).sort();
  assert.deepEqual(seeded, expected);
});

test('mọi mã quyền dùng ở route đều có trong DB (seed.sql)', () => {
  for (const code of Object.values(PERMISSIONS)) {
    const inBaseline = baseline.includes(`'${code}'`);
    const inMigration = migration.includes(`('${code}', '`);
    assert.ok(inBaseline || inMigration, `thiếu permission ${code}`);
  }
});

test('ma trận mặc định giữ nguyên quyền truy cập trước khi chuyển sang permission', () => {
  // App mobile: khách và thợ chỉ có quyền của app mình, không lấn sang trang quản trị.
  assert.deepEqual(defaultPermissionsForRole('CUSTOMER'),
    ['address.manage.own', 'attachment.upload', 'request.create.own', 'request.read.own']);
  assert.ok(!defaultPermissionsForRole('TECHNICIAN').includes('service.manage'));
  // ADMIN không tự có quyền app thợ: các API đó gắn với danh tính thợ.
  assert.ok(!defaultPermissionsForRole('ADMIN').includes(PERMISSIONS.VISIT_UPDATE_ASSIGNED));
  assert.ok(defaultPermissionsForRole('ADMIN').includes(PERMISSIONS.ROLE_PERMISSION_MANAGE));
  // Theo VPS 17/11/2026: MANAGER sửa được ma trận quyền (không cấp được quyền mình không có - role.service).
  assert.ok(defaultPermissionsForRole('MANAGER').includes(PERMISSIONS.ROLE_PERMISSION_MANAGE));
  // ADMIN không có quyền nghiệp vụ đơn (RP3 4.4); MANAGER và OFFICE_STAFF dùng chung request.manage.
  assert.ok(!defaultPermissionsForRole('ADMIN').includes(PERMISSIONS.REQUEST_MANAGE));
  // Staff: request.read.all (xem + thu tiền, không điều phối); Manager: request.manage (thêm giao / đổi thợ).
  assert.ok(defaultPermissionsForRole('OFFICE_STAFF').includes(PERMISSIONS.REQUEST_READ_ALL));
  assert.ok(!defaultPermissionsForRole('OFFICE_STAFF').includes(PERMISSIONS.REQUEST_MANAGE));
  assert.ok(defaultPermissionsForRole('MANAGER').includes(PERMISSIONS.REQUEST_MANAGE));
  assert.deepEqual(DEFAULT_GRANTS[PERMISSIONS.REPORT_READ], ['MANAGER']);
});

test('requirePermission: 401 khi chưa đăng nhập, 403 khi thiếu BẤT KỲ quyền nào (AND), quyền lấy theo request', async (t) => {
  const tokens = { a: 'a'.repeat(64), b: 'b'.repeat(64), c: 'c'.repeat(64) };
  const sessionService = {
    authenticate: async (token) => ({ user_id: token[0], role: { role_code: 'X' } }),
    permissionsFor: async (account) => ({ a: ['x.read', 'x.write'], b: ['x.read'], c: [] })[account.user_id],
  };
  const app = express();
  app.get('/both', authenticate(sessionService), requirePermission('x.read', 'x.write'), (_req, res) => res.json({ ok: true }));
  app.get('/read', authenticate(sessionService), requirePermission('x.read'), (_req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, token) => fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

  assert.equal((await call('/read')).status, 401);
  assert.equal((await call('/both', tokens.a)).status, 200);
  assert.equal((await call('/both', tokens.b)).status, 403);
  assert.equal((await call('/read', tokens.b)).status, 200);
  const denied = await call('/read', tokens.c);
  assert.equal(denied.status, 403);
  // Không tiết lộ thiếu quyền nào cho client.
  assert.ok(!JSON.stringify(await denied.json()).includes('x.read'));
  assert.throws(() => requirePermission(), TypeError);
});
