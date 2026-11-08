import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createServiceCatalogService } from '../src/modules/service-catalog/service-catalog.service.js';
import { toAdminService } from '../src/modules/service-catalog/service-catalog.mapper.js';

const tokens = { ADMIN: 'a'.repeat(64), MANAGER: 'b'.repeat(64), CUSTOMER: 'c'.repeat(64), OFFICE_STAFF: 'd'.repeat(64), TECHNICIAN: 'e'.repeat(64) };

// Repository giả trong bộ nhớ, mô phỏng đúng phần join danh mục và so tên không phân biệt hoa thường.
function createFakeRepository() {
  const categories = new Map([
    ['1', { category_id: '1', category_name: 'Điện lạnh', type_icon: 'may-lanh', icon: 'air-vent', color_icon: '#1e88e5', is_active: true }],
    ['2', { category_id: '2', category_name: 'Máy giặt', is_active: true }],
    ['3', { category_id: '3', category_name: 'Ngừng kinh doanh', is_active: false }],
  ]);
  const services = new Map();
  let nextId = 1;
  const calls = { updates: [], locks: [] };
  const withCategory = (row) => row && { ...row, category: { ...categories.get(row.category_id) } };
  const insert = (input) => {
    const id = String(nextId++);
    services.set(id, {
      service_id: id, ...input, base_price: Number(input.base_price).toFixed(2),
      created_at: '2026-11-03 01:02:03.123456', updated_at: '2026-11-03 01:02:03.123456',
    });
    return id;
  };
  insert({ category_id: '1', service_name: 'Vệ sinh điều hòa', description: 'Vệ sinh dàn lạnh', base_price: '180000', is_active: true });
  insert({ category_id: '1', service_name: 'Nạp gas điều hòa', description: null, base_price: '280000', is_active: false });
  insert({ category_id: '2', service_name: 'Vệ sinh lồng giặt', description: 'Máy cửa trên', base_price: '250000', is_active: true });
  insert({ category_id: '3', service_name: 'Sửa quạt cũ', description: null, base_price: '100000', is_active: false });

  const repository = {
    async listPublicServices() {
      return [...services.values()]
        .filter((row) => row.is_active && categories.get(row.category_id).is_active)
        .map((row) => ({ ...row, category: { category_name: categories.get(row.category_id).category_name, description: null, type_icon: categories.get(row.category_id).type_icon,
          icon: categories.get(row.category_id).icon, color_icon: categories.get(row.category_id).color_icon } }));
    },
    async findPublicServiceById(id) {
      return (await repository.listPublicServices()).find((row) => row.service_id === String(id)) ?? null;
    },
    async listServices({ page, limit, search, category_id, is_active }) {
      const needle = search.toLowerCase();
      const rows = [...services.values()]
        .filter((row) => !category_id || row.category_id === category_id)
        .filter((row) => is_active === undefined || row.is_active === is_active)
        .filter((row) => !needle || [row.service_name, row.description ?? ''].some((v) => v.toLowerCase().includes(needle)))
        .sort((a, b) => Number(b.service_id) - Number(a.service_id));
      return { items: rows.slice((page - 1) * limit, page * limit).map(withCategory), total: rows.length };
    },
    async findServiceById(id) { return withCategory(services.get(String(id))) ?? null; },
    async findCategoryById(id, { forUpdate } = {}) {
      if (forUpdate) calls.locks.push(String(id));
      return categories.get(String(id)) ?? null;
    },
    async existsServiceName(categoryId, name, excludeId) {
      return [...services.values()].some((row) => row.category_id === categoryId && row.service_id !== excludeId
        && row.service_name.trim().toLowerCase() === name.trim().toLowerCase());
    },
    async insertService(input) { return insert(input); },
    async updateService(id, input) {
      calls.updates.push({ id, input });
      const row = services.get(id);
      Object.assign(row, input);
      if (input.base_price !== undefined) row.base_price = Number(input.base_price).toFixed(2);
    },
  };
  return { repository, categories, services, calls };
}

async function startServer(serviceCatalogService) {
  const accounts = Object.fromEntries(Object.entries(tokens).map(([role, token], index) => [token, {
    user_id: String(index + 1), username: role.toLowerCase(), account_status: 'ACTIVE', role: { role_code: role },
  }]));
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const server = createApp({ sessionService, serviceCatalogService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}/api/v1`;
  async function request(path, { method = 'GET', role = 'ADMIN', body, prefix = '/management/services' } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (role) headers.Authorization = `Bearer ${tokens[role]}`;
    const response = await fetch(origin + prefix + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  return { server, request };
}

function setup() {
  const fake = createFakeRepository();
  const service = createServiceCatalogService({ transaction: async (work) => work({}), repository: () => fake.repository });
  return { fake, service };
}

test('Management services: chỉ ADMIN/MANAGER đã đăng nhập được thao tác; alias /admin/services vẫn chạy', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    const anonymous = await request('', { role: null });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.code, 'UNAUTHENTICATED');
    for (const role of ['CUSTOMER', 'OFFICE_STAFF', 'TECHNICIAN']) {
      for (const [path, method, body] of [['', 'GET'], ['/1', 'GET'], ['', 'POST', {}], ['/1', 'PATCH', {}], ['/1/status', 'PATCH', {}]]) {
        const res = await request(path, { method, role, body });
        assert.equal(res.status, 403, `${role} ${method} ${path}`);
        assert.equal(res.body.code, 'FORBIDDEN');
      }
    }
    // MANAGER có toàn quyền như ADMIN: xem, tạo, sửa, bật/tắt.
    const role = 'MANAGER';
    assert.equal((await request('', { role })).status, 200);
    assert.equal((await request('/1', { role })).status, 200);
    const created = await request('', { method: 'POST', role, body: { category_id: '1', service_name: 'Thay block', base_price: '500000' } });
    assert.equal(created.status, 201);
    const id = created.body.data.service.service_id;
    assert.equal((await request(`/${id}`, { method: 'PATCH', role, body: { base_price: '550000' } })).status, 200);
    assert.equal((await request(`/${id}/status`, { method: 'PATCH', role, body: { is_active: false } })).status, 200);
    // Alias cũ (deprecated) dùng chung router và guard.
    assert.equal((await request('', { role, prefix: '/admin/services' })).status, 200);
    assert.equal((await request('', { role: 'CUSTOMER', prefix: '/admin/services' })).status, 403);
  } finally {
    server.close();
  }
});

test('Admin services: danh sách có phân trang, tìm kiếm, lọc và response contract', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    const all = await request('?page=1&limit=2');
    assert.equal(all.status, 200);
    assert.equal(all.body.code, 'SERVICES_RETRIEVED');
    assert.deepEqual(all.body.data.pagination, { page: 1, limit: 2, total: 4, totalPages: 2 });
    assert.deepEqual(all.body.data.items.map((s) => s.service_id), [4, 3]);
    const page2 = await request('?page=2&limit=2');
    assert.deepEqual(page2.body.data.items.map((s) => s.service_id), [2, 1]);

    const item = page2.body.data.items[1];
    // Dòng danh sách không có mô tả/created_at; các trường đó chỉ có ở API chi tiết.
    assert.deepEqual(item, {
      service_id: 1, service_name: 'Vệ sinh điều hòa', base_price: '180000.00', is_active: true,
      category: { category_id: 1, category_name: 'Điện lạnh', is_active: true },
      updated_at: '2026-11-03T01:02:03.123Z',
    });

    const search = await request('?search=' + encodeURIComponent('VỆ SINH'));
    assert.deepEqual(search.body.data.items.map((s) => s.service_id), [3, 1]);
    const byDescription = await request('?search=' + encodeURIComponent('cửa trên'));
    assert.deepEqual(byDescription.body.data.items.map((s) => s.service_id), [3]);
    const byCategory = await request('?category_id=1');
    assert.deepEqual(byCategory.body.data.items.map((s) => s.service_id), [2, 1]);
    const inactive = await request('?is_active=false&category_id=1');
    assert.deepEqual(inactive.body.data.items.map((s) => s.service_id), [2]);
    const active = await request('?is_active=true');
    assert.equal(active.body.data.pagination.total, 2);
    const empty = await request('?page=9');
    assert.deepEqual(empty.body.data.items, []);
    assert.equal(empty.body.data.pagination.total, 4);

    for (const query of ['?limit=0', '?limit=101', '?page=0', '?is_active=yes', '?category_id=abc', '?sort=name']) {
      const bad = await request(query);
      assert.equal(bad.status, 400, query);
      assert.equal(bad.body.code, 'VALIDATION_ERROR');
      assert.equal(bad.body.data, null);
    }
  } finally {
    server.close();
  }
});

test('Admin services: xem chi tiết và lỗi ID', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    const detail = await request('/3');
    assert.equal(detail.status, 200);
    assert.equal(detail.body.code, 'SERVICE_DETAIL_RETRIEVED');
    assert.equal(detail.body.data.service.service_name, 'Vệ sinh lồng giặt');
    assert.equal(detail.body.data.service.category.category_name, 'Máy giặt');
    assert.equal((await request('/abc')).status, 400);
    assert.equal((await request('/99999999999999999999')).status, 400);
    const missing = await request('/999');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'SERVICE_NOT_FOUND');
  } finally {
    server.close();
  }
});

test('Admin services: tạo dịch vụ, dữ liệu sai, trùng tên và danh mục không hợp lệ', async () => {
  const { fake, service } = setup();
  const { server, request } = await startServer(service);
  try {
    const created = await request('', { method: 'POST', body: { category_id: 2, service_name: '  Sửa máy giặt rung lắc ', base_price: 320000.5 } });
    assert.equal(created.status, 201);
    assert.equal(created.body.code, 'SERVICE_CREATED');
    const svc = created.body.data.service;
    assert.equal(svc.service_id, 5);
    assert.equal(svc.category_id, 2);
    assert.equal(svc.service_name, 'Sửa máy giặt rung lắc');
    assert.equal(svc.description, null);
    assert.equal(svc.base_price, '320000.50');
    assert.equal(svc.is_active, true);
    assert.deepEqual(fake.calls.locks, ['2']);

    const priceAsString = await request('', { method: 'POST', body: { category_id: '1', service_name: 'Lắp điều hòa', base_price: '0', is_active: false, description: '' } });
    assert.equal(priceAsString.status, 201);
    assert.equal(priceAsString.body.data.service.base_price, '0.00');
    assert.equal(priceAsString.body.data.service.is_active, false);
    assert.equal(priceAsString.body.data.service.description, null);

    const invalidBodies = [
      [{ category_id: '1', service_name: 'Giá âm', base_price: -1 }, 'base_price', 'Giá dịch vụ không được âm.'],
      [{ category_id: '1', service_name: 'Giá âm chuỗi', base_price: '-0.01' }, 'base_price', 'Giá dịch vụ không được âm.'],
      [{ category_id: '1', service_name: 'Giá lẻ', base_price: '10.123' }, 'base_price'],
      [{ category_id: '1', service_name: 'Giá quá lớn', base_price: '10000000000000' }, 'base_price'],
      [{ category_id: '1', service_name: 'Giá chữ', base_price: 'abc' }, 'base_price'],
      [{ category_id: '1', service_name: '   ', base_price: 1 }, 'service_name'],
      [{ category_id: '1', service_name: 'x'.repeat(201), base_price: 1 }, 'service_name'],
      [{ category_id: '1', base_price: 1 }, 'service_name'],
      [{ service_name: 'Không danh mục', base_price: 1 }, 'category_id'],
      [{ category_id: 'abc', service_name: 'ID sai', base_price: 1 }, 'category_id'],
      [{ category_id: '1', service_name: 'Thiếu giá' }, 'base_price'],
      [{ category_id: '1', service_name: 'Trạng thái sai', base_price: 1, is_active: 'yes' }, 'is_active'],
      [{ category_id: '1', service_name: 'Trường lạ', base_price: 1, service_code: 'X' }, 'body'],
    ];
    for (const [body, field, message] of invalidBodies) {
      const res = await request('', { method: 'POST', body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.code, 'VALIDATION_ERROR');
      assert.ok(res.body.errors.some((e) => e.field === field && (!message || e.message === message)), JSON.stringify(res.body.errors));
    }

    const duplicate = await request('', { method: 'POST', body: { category_id: '1', service_name: ' VỆ SINH ĐIỀU HÒA ', base_price: 1 } });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code, 'SERVICE_NAME_CONFLICT');
    const sameNameOtherCategory = await request('', { method: 'POST', body: { category_id: '2', service_name: 'Vệ sinh điều hòa', base_price: 1 } });
    assert.equal(sameNameOtherCategory.status, 201);

    const missingCategory = await request('', { method: 'POST', body: { category_id: '999', service_name: 'Mới', base_price: 1 } });
    assert.equal(missingCategory.status, 404);
    assert.equal(missingCategory.body.code, 'CATEGORY_NOT_FOUND');
    const inactiveCategory = await request('', { method: 'POST', body: { category_id: '3', service_name: 'Mới', base_price: 1 } });
    assert.equal(inactiveCategory.status, 409);
    assert.equal(inactiveCategory.body.code, 'CATEGORY_INACTIVE');

    const malformed = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/management/services`, {
      method: 'POST', headers: { Authorization: `Bearer ${tokens.ADMIN}`, 'Content-Type': 'application/json' }, body: '{bad',
    });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).code, 'INVALID_JSON');
  } finally {
    server.close();
  }
});

test('Admin services: ràng buộc unique ở DB trả 409 khi hai request tạo cùng tên', async () => {
  const { fake } = setup();
  const service = createServiceCatalogService({
    transaction: async (work) => work({}),
    repository: () => ({
      ...fake.repository,
      async insertService() { throw Object.assign(new Error('duplicate key'), { code: '23505' }); },
    }),
  });
  await assert.rejects(
    service.createService({ category_id: '1', service_name: 'Song song', base_price: 1 }),
    (error) => error.status === 409 && error.code === 'SERVICE_NAME_CONFLICT',
  );
});

test('Admin services: cập nhật một phần, đổi danh mục, trùng tên và giá', async () => {
  const { fake, service } = setup();
  const { server, request } = await startServer(service);
  try {
    const price = await request('/1', { method: 'PATCH', body: { base_price: '199000.9' } });
    assert.equal(price.status, 200);
    assert.equal(price.body.code, 'SERVICE_UPDATED');
    assert.equal(price.body.data.service.base_price, '199000.90');
    assert.equal(price.body.data.service.service_name, 'Vệ sinh điều hòa');
    // Chỉ gửi đúng cột của bảng service xuống repository, không đụng giá đã lưu ở nơi khác.
    assert.deepEqual(fake.calls.updates.at(-1), { id: '1', input: { base_price: '199000.9' } });

    const description = await request('/1', { method: 'PATCH', body: { description: null } });
    assert.equal(description.status, 200);
    assert.equal(description.body.data.service.description, null);

    const sameNameDifferentCase = await request('/1', { method: 'PATCH', body: { service_name: 'VỆ SINH điều hòa' } });
    assert.equal(sameNameDifferentCase.status, 200);
    const duplicateName = await request('/1', { method: 'PATCH', body: { service_name: 'nạp gas điều hòa' } });
    assert.equal(duplicateName.status, 409);
    assert.equal(duplicateName.body.code, 'SERVICE_NAME_CONFLICT');

    const moved = await request('/1', { method: 'PATCH', body: { category_id: '2' } });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.data.service.category_id, 2);
    assert.equal(moved.body.data.service.category.category_name, 'Máy giặt');
    const moveDuplicate = await request('/3', { method: 'PATCH', body: { category_id: '1', service_name: 'Nạp gas điều hòa' } });
    assert.equal(moveDuplicate.status, 409);
    const moveInactive = await request('/1', { method: 'PATCH', body: { category_id: '3' } });
    assert.equal(moveInactive.status, 409);
    assert.equal(moveInactive.body.code, 'CATEGORY_INACTIVE');
    const moveMissing = await request('/1', { method: 'PATCH', body: { category_id: '999' } });
    assert.equal(moveMissing.status, 404);
    assert.equal(moveMissing.body.code, 'CATEGORY_NOT_FOUND');

    // Dịch vụ thuộc danh mục đã tắt: vẫn sửa được thông tin nhưng không bật lại được.
    const editInInactive = await request('/4', { method: 'PATCH', body: { base_price: 120000 } });
    assert.equal(editInInactive.status, 200);
    const enableInInactive = await request('/4', { method: 'PATCH', body: { is_active: true } });
    assert.equal(enableInInactive.status, 409);
    assert.equal(enableInInactive.body.code, 'CATEGORY_INACTIVE');

    for (const body of [{}, { base_price: -5 }, { service_name: '' }, { is_active: 1 }, { unknown: true }]) {
      const res = await request('/1', { method: 'PATCH', body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.code, 'VALIDATION_ERROR');
    }
    assert.equal((await request('/abc', { method: 'PATCH', body: { base_price: 1 } })).status, 400);
    const missing = await request('/999', { method: 'PATCH', body: { base_price: 1 } });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'SERVICE_NOT_FOUND');
  } finally {
    server.close();
  }
});

test('Admin services: bật/tắt dịch vụ, không tự tắt theo danh mục', async () => {
  const { fake, service } = setup();
  const { server, request } = await startServer(service);
  try {
    const disabled = await request('/1/status', { method: 'PATCH', body: { is_active: false } });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.code, 'SERVICE_STATUS_UPDATED');
    assert.equal(disabled.body.data.service.is_active, false);
    assert.equal(fake.services.has('1'), true);

    const enabled = await request('/1/status', { method: 'PATCH', body: { is_active: true } });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.data.service.is_active, true);

    // Tắt danh mục không đổi is_active của từng dịch vụ; chỉ chặn bật lại dịch vụ đang tắt.
    fake.categories.get('1').is_active = false;
    const stillActive = await request('/1');
    assert.equal(stillActive.body.data.service.is_active, true);
    assert.equal(stillActive.body.data.service.category.is_active, false);
    const enableBlocked = await request('/2/status', { method: 'PATCH', body: { is_active: true } });
    assert.equal(enableBlocked.status, 409);
    assert.equal(enableBlocked.body.code, 'CATEGORY_INACTIVE');
    const disableAllowed = await request('/1/status', { method: 'PATCH', body: { is_active: false } });
    assert.equal(disableAllowed.status, 200);

    for (const body of [{}, { is_active: 'true' }, { is_active: true, extra: 1 }]) {
      const res = await request('/1/status', { method: 'PATCH', body });
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal((await request('/999/status', { method: 'PATCH', body: { is_active: true } })).status, 404);
  } finally {
    server.close();
  }
});

test('Admin services: ID trong giới hạn an toàn trả số, BIGINT lớn giữ chuỗi', () => {
  const mapped = toAdminService({
    service_id: '9223372036854775807', category_id: '7', service_name: 'A', description: null, base_price: '1.00',
    is_active: true, category: { category_id: '7', category_name: 'B', is_active: true },
    created_at: '2026-11-03 01:02:03', updated_at: '2026-11-03 01:02:03',
  });
  assert.equal(mapped.service_id, '9223372036854775807');
  assert.equal(mapped.category_id, 7);
  assert.equal(mapped.category.category_id, 7);
  assert.equal(mapped.created_at, '2026-11-03T01:02:03.000Z');
});

test('Public services: Guest/Customer chỉ thấy dịch vụ đang bật thuộc danh mục đang bật', async () => {
  const { fake, service } = setup();
  const { server } = await startServer(service);
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    for (const path of ['/services', '/customer/services']) {
      const res = await fetch(base + path);
      assert.equal(res.status, 200, path);
      const body = await res.json();
      assert.equal(body.code, 'SERVICE_CATALOG');
      assert.deepEqual(body.data.items.map((s) => s.service_id), [1, 3]);
      // Thẻ danh sách không có mô tả; mô tả dịch vụ/danh mục lấy ở GET /services/:id.
      assert.deepEqual(body.data.items[0], {
        service_id: 1, category_id: 1, category_name: 'Điện lạnh', category_type_icon: 'may-lanh', category_icon: 'air-vent',
        category_color_icon: '#1e88e5', service_name: 'Vệ sinh điều hòa',
        base_price: '180000.00',
      });
    }
    // Tắt danh mục: dịch vụ bị ẩn khỏi API công khai nhưng is_active của dịch vụ giữ nguyên.
    fake.categories.get('1').is_active = false;
    const hidden = await (await fetch(base + '/services')).json();
    assert.deepEqual(hidden.data.items.map((s) => s.service_id), [3]);
    assert.equal(fake.services.get('1').is_active, true);
  } finally {
    server.close();
  }
});

test('Public services: xem chi tiết chỉ với dịch vụ đang bật thuộc danh mục đang bật', async () => {
  const { fake, service } = setup();
  const { server } = await startServer(service);
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = async (path) => {
    const res = await fetch(base + path);
    return { status: res.status, body: await res.json() };
  };
  try {
    for (const prefix of ['/services', '/customer/services']) {
      const detail = await get(prefix + '/1');
      assert.equal(detail.status, 200, prefix);
      assert.equal(detail.body.code, 'SERVICE_DETAIL_RETRIEVED');
      assert.deepEqual(detail.body.data.service, {
        service_id: 1, category_id: 1, service_name: 'Vệ sinh điều hòa', description: 'Vệ sinh dàn lạnh',
        base_price: '180000.00', is_active: true, category_name: 'Điện lạnh', category_description: null, category_type_icon: 'may-lanh',
        category_icon: 'air-vent', category_color_icon: '#1e88e5',
      });
    }
    assert.equal((await get('/services/abc')).status, 400);
    // Dịch vụ tắt, dịch vụ thuộc danh mục tắt và ID không tồn tại đều trả 404.
    for (const id of ['2', '4', '999']) {
      const missing = await get('/services/' + id);
      assert.equal(missing.status, 404, id);
      assert.equal(missing.body.code, 'SERVICE_NOT_FOUND');
    }
    fake.categories.get('1').is_active = false;
    assert.equal((await get('/services/1')).status, 404);
  } finally {
    server.close();
  }
});
