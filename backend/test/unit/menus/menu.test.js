import test from 'node:test';
import assert from 'node:assert/strict';
import { createMenuService } from '../../../src/modules/menus/menu.service.js';
import { createMenuSchema } from '../../../src/modules/menus/menu.validator.js';

/** Dòng menu như repository trả về (findAllAdmin). */
function row(id, key, extra = {}) {
  return {
    id: String(id), key, parentId: null, type: 'item', title: key, path: `/${key}`, icon: null, badge: null,
    badgeVariant: null, permissionId: null, permission: null, sortOrder: id * 10, isActive: true,
    isExternal: false, isCollapse: false, collapseTitle: null, expandTitle: null, ...extra,
  };
}

/** Repository giả: findActive áp đúng luật của repo thật (cha tắt, permission lạ). */
function fakeRepository(rows, log = []) {
  return () => ({
    lockTree: async () => {},
    findAllAdmin: async () => rows,
    findAdminById: async (id) => rows.find((r) => r.id === String(id)) ?? null,
    findActive: async () => {
      const active = rows.filter((r) => r.isActive);
      const keyById = new Map(active.map((r) => [r.id, r.key]));
      return active
        .map((r) => ({ ...r, parentKey: r.parentId === null ? null : keyById.get(r.parentId) }))
        .filter((r) => r.parentKey !== undefined && !(r.permissionId !== null && r.permission === null));
    },
    createMenu: async (input) => { log.push(['create', input]); return '100'; },
    updateMenu: async (id, patch) => log.push(['update', id, patch]),
    reorder: async (items) => log.push(['reorder', items]),
    findPermissions: async () => [
      { id: '19', code: 'request.read.all' }, { id: '20', code: 'request.manage' }, { id: '7', code: 'account.read' },
    ],
  });
}

const service = (rows, log) => createMenuService({ repository: fakeRepository(rows, log), transaction: (work) => work({}) });

test('sidebar lọc theo quyền; cha bị từ chối kéo theo cả nhánh', async () => {
  const rows = [
    row(1, 'dashboard'),
    row(2, 'accounts', { permission: 'account.read', permissionId: '7' }),
    row(3, 'settings', { path: null, permission: 'role.read', permissionId: '8' }),
    row(4, 'roles', { parentId: '3', permission: null }),
  ];
  const keys = (tree) => tree.map((n) => n.key);
  assert.deepEqual(keys(await service(rows).forUser(['account.read', 'role.read'])), ['dashboard', 'accounts', 'settings']);
  // Không có role.read: mục cha "settings" bị bỏ, kéo theo "roles" dù "roles" không gắn quyền.
  assert.deepEqual(keys(await service(rows).forUser([])), ['dashboard']);
});

test('dọn heading/separator mồ côi và mục cha rỗng', async () => {
  const rows = [
    row(1, 'sep-top', { type: 'separator', title: null, path: null }),
    row(2, 'h-main', { type: 'heading', path: null }),
    row(3, 'dashboard'),
    row(4, 'h-admin', { type: 'heading', path: null }),
    row(5, 'accounts', { permission: 'account.read', permissionId: '7' }),
    row(6, 'sep-a', { type: 'separator', title: null, path: null }),
    row(7, 'sep-b', { type: 'separator', title: null, path: null }),
    row(8, 'group', { path: null }),
  ];
  const tree = await service(rows).forUser([]);
  // Heading "h-admin" mất hết item -> bỏ; separator đầu/đôi/cuối -> bỏ; "group" không path, không con -> bỏ.
  assert.deepEqual(tree, [{ key: 'h-main', heading: 'h-main' }, { key: 'dashboard', title: 'dashboard', path: '/dashboard' }]);
});

test('cha đang tắt ẩn cả con; permission không còn tồn tại thì ẩn, không coi là công khai', async () => {
  const rows = [
    row(1, 'parent', { isActive: false, path: null }),
    row(2, 'child', { parentId: '1' }),
    row(3, 'broken', { permissionId: '99', permission: null }),
    row(4, 'ok'),
  ];
  assert.deepEqual((await service(rows).forUser([])).map((n) => n.key), ['ok']);
});

test('node trả cho sidebar bỏ khóa null và không lộ permission', async () => {
  const rows = [row(1, 'ext', { path: 'https://example.com', isExternal: true, icon: 'globe', permission: 'x', permissionId: '1' })];
  const [node] = await service(rows).forUser(['x']);
  assert.deepEqual(node, { key: 'ext', title: 'ext', path: 'https://example.com', icon: 'globe', isExternal: true });
});

test('chặn vòng lặp và quá 3 tầng khi sửa/kéo thả', async () => {
  const rows = [row(1, 'a', { path: null }), row(2, 'b', { parentId: '1', path: null }), row(3, 'c', { parentId: '2' })];
  const actor = { userId: '1' };
  await assert.rejects(service(rows).update(actor, '1', { parent_id: '3' }), { code: 'MENU_CYCLE' });
  await assert.rejects(
    service([...rows, row(4, 'd')]).reorder(actor, { items: [{ id: '4', parent_id: '3', sort_order: 10 }] }),
    { code: 'MENU_TOO_DEEP' });
  await assert.rejects(
    service(rows).reorder(actor, { items: [{ id: '3', parent_id: null, sort_order: 1 }, { id: '3', parent_id: '1', sort_order: 2 }] }),
    { code: 'MENU_ORDER_DUPLICATE_ID' });
});

test('id menu trên URL: sai định dạng 400, không có 404 (đọc, sửa, kéo thả)', async () => {
  const rows = [row(1, 'a')];
  const actor = { userId: '1' };
  for (const bad of ['abc', '0', '07']) {
    await assert.rejects(service(rows).getById(bad), { status: 400, code: 'VALIDATION_ERROR' });
    await assert.rejects(service(rows).update(actor, bad, { title: 'X' }), { status: 400, code: 'VALIDATION_ERROR' });
  }
  await assert.rejects(service(rows).update(actor, '9', { title: 'X' }), { status: 404, code: 'MENU_NOT_FOUND' });
  await assert.rejects(service(rows).reorder(actor, { items: [{ id: '9', parent_id: null, sort_order: 1 }] }),
    { status: 404, code: 'MENU_NOT_FOUND' });
});

test('luật hình dạng kiểm trên KẾT QUẢ sau khi trộn patch', async () => {
  const actor = { userId: '1' };
  const log = [];
  // Đổi item thành heading mà không gỡ path -> vẫn là heading có path -> chặn.
  await assert.rejects(service([row(1, 'a')], log).update(actor, '1', { type: 'heading' }), { code: 'MENU_NONITEM_HAS_PATH' });
  await assert.rejects(service([], log).create(actor, { menu_key: 'x', type: 'item' }), { code: 'MENU_ITEM_NEEDS_TITLE' });
  await assert.rejects(service([], log).create(actor, { menu_key: 'x', type: 'item', title: 'X', is_external: true }),
    { code: 'MENU_EXTERNAL_NEEDS_PATH' });
  assert.equal(log.length, 0, 'không ghi gì khi vi phạm luật');
});

test('path chỉ nhận đường dẫn nội bộ hoặc http(s): chặn javascript: và //domain', () => {
  const parse = (path) => createMenuSchema.safeParse({ menu_key: 'x', type: 'item', title: 'X', path }).success;
  assert.equal(parse('/admin/accounts'), true);
  assert.equal(parse('https://example.com/a'), true);
  assert.equal(parse('javascript:alert(1)'), false);
  assert.equal(parse('//evil.example.com'), false);
  assert.equal(parse('/a"><script>'), false);
});

test('tạo / sửa / kéo thả: khóa cây rồi mới đọc và kiểm vòng lặp trong cùng transaction', async () => {
  const order = [];
  const rows = [row(1, 'a'), row(2, 'b', { parentId: '1' })];
  const repo = {
    lockTree: async () => { order.push('lock'); },
    findAllAdmin: async () => { order.push('read'); return rows; },
    findAdminById: async (id) => rows.find((r) => r.id === String(id)) ?? null,
    createMenu: async () => { order.push('write'); return '9'; },
    updateMenu: async () => { order.push('write'); },
    reorder: async () => { order.push('write'); },
  };
  const svc = createMenuService({ repository: () => repo, transaction: (work) => { order.push('tx'); return work({}); } });
  const who = { userId: '1' };
  await svc.reorder(who, { items: [{ id: '2', parent_id: null, sort_order: 1 }] });
  await svc.update(who, '2', { title: 'B' }).catch(() => {});
  await svc.create(who, { menu_key: 'c', type: 'item', title: 'C', path: '/c' }).catch(() => {});
  assert.deepEqual(order.slice(0, 4), ['tx', 'lock', 'read', 'write']);
  assert.equal(order.filter((x) => x === 'tx').length, 3);
  assert.deepEqual(order.filter((x) => x !== 'tx'), ['lock', 'read', 'write', 'lock', 'read', 'write', 'lock', 'read', 'write']);
});

test('trang đã biết: sidebar ẩn/hiện theo quyền API của trang, không theo quyền lưu sai trong DB', async () => {
  // Lỗi thật 18/11: mục "Yêu cầu dịch vụ" gắn request.read.all, API đòi request.manage.
  const rows = [
    row(1, 'orders', { path: '/admin/orders', permission: 'request.read.all', permissionId: '19' }),
    row(2, 'technicians', { path: '/admin/technicians/', permission: null }),
    row(3, 'other', { permission: 'request.read.all', permissionId: '19' }),
    // Dòng thật trên VPS: menu_key service_requests, path /service-requests.
    row(4, 'service_requests', { path: '/service-requests', permission: 'request.read.all', permissionId: '19' }),
  ];
  const keys = (tree) => tree.map((n) => n.key);
  // Chỉ có request.read.all: không thấy 2 trang cần request.manage; mục lạ vẫn theo quyền trong DB.
  // Có 1 trong 2 quyền (request.read.all / request.manage) là hiện menu Yêu cầu dịch vụ.
  assert.deepEqual(keys(await service(rows).forUser(['request.read.all'])), ['orders', 'other', 'service_requests']);
  // Điều phối & Lịch hẹn: chỉ request.manage (Manager); Staff có request.read.all thấy Yêu cầu dịch vụ, không thấy Điều phối.
  assert.deepEqual(keys(await service(rows).forUser(['request.manage'])), ['orders', 'technicians', 'service_requests']);
  // Mục trang đã biết KHÔNG gắn quyền cũng không còn hiện cho mọi người.
  assert.deepEqual(keys(await service(rows).forUser([])), []);
  // Mục đang tắt trên VPS, gắn NULL: bật lên thì vẫn theo quyền của trang.
  const vps = [row(1, 'payment_management', { path: '/payments' }), row(2, 'job_monitoring', { path: '/jobs/monitoring' })];
  assert.deepEqual(keys(await service(vps).forUser(['report.read'])).includes('payment_management'), false);
  assert.deepEqual(keys(await service(vps).forUser(['request.read.all'])), ['payment_management']);
  assert.deepEqual(keys(await service(vps).forUser(['request.manage'])), ['payment_management']);
  assert.deepEqual(keys(await service(vps).forUser(['report.read'])), ['job_monitoring']);
});
