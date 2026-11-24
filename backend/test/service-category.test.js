import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createServiceCategoryService } from '../src/modules/service-categories/service-category.service.js';

const tokens = { ADMIN: 'a'.repeat(64), MANAGER: 'b'.repeat(64), CUSTOMER: 'c'.repeat(64), OFFICE_STAFF: 'd'.repeat(64), TECHNICIAN: 'e'.repeat(64) };

// Repository giả trong bộ nhớ, so tên không phân biệt hoa thường như truy vấn thật.
function createFakeRepository() {
  const categories = new Map();
  let nextId = 1;
  const locks = [];
  const insert = (input) => {
    const id = String(nextId++);
    categories.set(id, { category_id: id, ...input, created_at: '2026-11-03 01:02:03.123456', updated_at: '2026-11-03 01:02:03.123456' });
    return id;
  };
  insert({ category_name: 'Điện lạnh', description: 'Điều hòa, tủ lạnh', type_icon: 'may-lanh', icon: 'air-vent', color_icon: '#1e88e5', is_active: true });
  insert({ category_name: 'Máy giặt', description: null, type_icon: null, is_active: true });
  insert({ category_name: 'Ngừng kinh doanh', description: null, type_icon: null, is_active: false });
  const services = [
    { service_id: '10', category_id: '1', service_name: 'Vệ sinh máy lạnh', base_price: '350000.00', is_active: true },
    { service_id: '11', category_id: '1', service_name: 'Nạp gas máy lạnh', base_price: '450000.00', is_active: false },
    { service_id: '12', category_id: '2', service_name: 'Sửa máy giặt', base_price: '300000.00', is_active: true },
  ];
  const repository = {
    async listServicesByCategory(id, { activeOnly = false } = {}) {
      return services.filter((row) => row.category_id === String(id) && (!activeOnly || row.is_active));
    },
    async listCategories({ page, limit, search, is_active }) {
      const needle = search.toLowerCase();
      const rows = [...categories.values()]
        .filter((row) => is_active === undefined || row.is_active === is_active)
        .filter((row) => !needle || [row.category_name, row.description ?? ''].some((v) => v.toLowerCase().includes(needle)))
        .sort((a, b) => Number(b.category_id) - Number(a.category_id));
      return { items: rows.slice((page - 1) * limit, page * limit), total: rows.length };
    },
    async findCategoryById(id, { forUpdate } = {}) {
      if (forUpdate) locks.push(String(id));
      return categories.get(String(id)) ?? null;
    },
    async existsCategoryName(name, excludeId) {
      return [...categories.values()].some((row) => row.category_id !== excludeId
        && row.category_name.trim().toLowerCase() === name.trim().toLowerCase());
    },
    async insertCategory(input) { return insert(input); },
    async updateCategory(id, input) { Object.assign(categories.get(id), input); },
  };
  return { repository, categories, locks };
}

async function startServer() {
  const fake = createFakeRepository();
  const serviceCategoryService = createServiceCategoryService({
    transaction: async (work) => work({}), repository: () => fake.repository,
  });
  const accounts = Object.fromEntries(Object.entries(tokens).map(([role, token], index) => [token, {
    user_id: String(index + 1), username: role.toLowerCase(), account_status: 'ACTIVE', role: { role_code: role },
  }]));
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const server = createApp({ sessionService, serviceCategoryService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}/api/v1`;
  async function request(path, { method = 'GET', role = 'ADMIN', body, prefix = '/management/service-categories' } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (role) headers.Authorization = `Bearer ${tokens[role]}`;
    const response = await fetch(origin + prefix + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  return { fake, server, request };
}

test('Danh mục: nhân viên có category.read được xem, chỉ ADMIN/MANAGER được ghi', async () => {
  const { server, request } = await startServer();
  try {
    assert.equal((await request('', { role: null })).status, 401);
    // CUSTOMER: không xem, không ghi. OFFICE_STAFF/TECHNICIAN có category.read: xem được, ghi 403.
    for (const role of ['CUSTOMER', 'OFFICE_STAFF', 'TECHNICIAN']) {
      if (role !== 'CUSTOMER') {
        assert.equal((await request('', { role })).status, 200, role);
        assert.equal((await request('/1', { role })).status, 200, role);
      }
      const cases = [['', 'POST', {}], ['/1', 'PATCH', {}], ['/1/status', 'PATCH', {}]];
      if (role === 'CUSTOMER') cases.unshift(['', 'GET'], ['/1', 'GET']);
      for (const [path, method, body] of cases) {
        const res = await request(path, { method, role, body });
        assert.equal(res.status, 403, `${role} ${method} ${path}`);
      }
    }
    // MANAGER có toàn quyền như ADMIN: xem, tạo, sửa, bật/tắt.
    const role = 'MANAGER';
    assert.equal((await request('', { role })).status, 200);
    assert.equal((await request('/1', { role })).status, 200);
    const created = await request('', { method: 'POST', role, body: { category_name: 'Điện nước', type_icon: 'dien-nuoc' } });
    assert.equal(created.status, 201);
    const id = created.body.data.category.category_id;
    assert.equal((await request(`/${id}`, { method: 'PATCH', role, body: { description: 'Sửa ống nước' } })).status, 200);
    const off = await request(`/${id}/status`, { method: 'PATCH', role, body: { is_active: false } });
    assert.equal(off.status, 200);
    assert.equal(off.body.data.category.is_active, false);
    // Alias cũ (deprecated) dùng chung router và guard.
    assert.equal((await request('', { role, prefix: '/admin/service-categories' })).status, 200);
    assert.equal((await request('', { role: 'CUSTOMER', prefix: '/admin/service-categories' })).status, 403);
  } finally {
    server.close();
  }
});

test('Danh mục: danh sách phân trang/tìm kiếm/lọc dùng mapper rút gọn, chi tiết đầy đủ', async () => {
  const { server, request } = await startServer();
  try {
    const all = await request('?page=1&limit=2');
    assert.equal(all.status, 200);
    assert.equal(all.body.code, 'CATEGORIES_RETRIEVED');
    assert.deepEqual(all.body.data.pagination, { page: 1, limit: 2, total: 3, totalPages: 2 });
    assert.deepEqual(all.body.data.items[1], {
      category_id: 2, category_name: 'Máy giặt', type_icon: null, icon: null, color_icon: null, is_active: true, updated_at: '2026-11-03T01:02:03.123Z',
    });
    assert.deepEqual((await request('?search=' + encodeURIComponent('TỦ LẠNH'))).body.data.items.map((c) => c.category_id), [1]);
    assert.deepEqual((await request('?is_active=false')).body.data.items.map((c) => c.category_id), [3]);
    const detail = await request('/1');
    assert.deepEqual(detail.body.data.category, {
      category_id: 1, category_name: 'Điện lạnh', description: 'Điều hòa, tủ lạnh', type_icon: 'may-lanh', icon: 'air-vent',
      color_icon: '#1e88e5', is_active: true,
      created_at: '2026-11-03T01:02:03.123Z', updated_at: '2026-11-03T01:02:03.123Z',
      // Người có category.manage thấy cả dịch vụ đã tắt; chỉ dịch vụ của đúng danh mục này.
      services: [
        { service_id: 10, service_name: 'Vệ sinh máy lạnh', base_price: '350000.00', is_active: true },
        { service_id: 11, service_name: 'Nạp gas máy lạnh', base_price: '450000.00', is_active: false },
      ],
    });
    assert.deepEqual((await request('/3')).body.data.category.services, []);
    assert.equal((await request('/99')).body.code, 'CATEGORY_NOT_FOUND');
    for (const query of ['/abc', '/0', '/07', '?limit=0', '?limit=101', '?is_active=yes', '?sort=name']) {
      assert.equal((await request(query)).status, 400, query);
    }
  } finally {
    server.close();
  }
});

test('Danh mục: tạo, sửa một phần, trùng tên không phân biệt hoa thường, bật/tắt', async () => {
  const { fake, server, request } = await startServer();
  try {
    const created = await request('', { method: 'POST', body: { category_name: '  Điều hòa ', description: '', type_icon: ' snowflake ' } });
    assert.equal(created.status, 201);
    assert.equal(created.body.code, 'CATEGORY_CREATED');
    assert.equal(created.body.data.category.category_name, 'Điều hòa');
    assert.equal(created.body.data.category.description, null);
    assert.equal(created.body.data.category.type_icon, 'snowflake');
    assert.equal(created.body.data.category.is_active, true);
    const id = created.body.data.category.category_id;

    assert.equal((await request('', { method: 'POST', body: { category_name: 'ĐIỆN LẠNH' } })).body.code, 'CATEGORY_NAME_CONFLICT');
    for (const body of [{}, { category_name: '' }, { category_name: 'x'.repeat(201) }, { category_name: 'A', extra: 1 },
      { category_name: 'A', type_icon: '<svg>' }, { category_name: 'A', type_icon: 'https://x.com/a.png' },
      { category_name: 'A', type_icon: '-icon' }, { category_name: 'A', type_icon: 'x'.repeat(51) }, { category_name: 'A', type_icon: 1 }]) {
      assert.equal((await request('', { method: 'POST', body })).status, 400, JSON.stringify(body));
    }

    const updated = await request(`/${id}`, { method: 'PATCH', body: { description: 'Lắp đặt, vệ sinh' } });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.category.description, 'Lắp đặt, vệ sinh');
    assert.equal(updated.body.data.category.category_name, 'Điều hòa');
    assert.ok(fake.locks.includes(String(id)));
    assert.equal(updated.body.data.category.type_icon, 'snowflake');
    // Đổi icon, rồi xóa icon bằng null hoặc chuỗi rỗng.
    const setIcon = async (type_icon) => request(`/${id}`, { method: 'PATCH', body: { type_icon } });
    assert.equal((await setIcon('AirVent')).body.data.category.type_icon, 'AirVent');
    assert.equal((await setIcon(null)).body.data.category.type_icon, null);
    assert.equal((await setIcon('ac_unit')).body.data.category.type_icon, 'ac_unit');
    assert.equal((await setIcon('')).body.data.category.type_icon, null);
    assert.equal((await setIcon('a b')).status, 400);
    // Đổi hoa thường tên của chính nó không bị coi là trùng.
    assert.equal((await request(`/${id}`, { method: 'PATCH', body: { category_name: 'ĐIỀU HÒA' } })).status, 200);
    assert.equal((await request(`/${id}`, { method: 'PATCH', body: { category_name: 'máy giặt' } })).status, 409);
    assert.equal((await request(`/${id}`, { method: 'PATCH', body: {} })).status, 400);
    assert.equal((await request('/99', { method: 'PATCH', body: { description: 'x' } })).status, 404);

    const off = await request(`/${id}/status`, { method: 'PATCH', body: { is_active: false } });
    assert.equal(off.body.code, 'CATEGORY_STATUS_UPDATED');
    assert.equal(off.body.data.category.is_active, false);
    assert.equal((await request(`/${id}/status`, { method: 'PATCH', body: { is_active: 'no' } })).status, 400);
    assert.equal((await request('/99/status', { method: 'PATCH', body: { is_active: true } })).status, 404);
  } finally {
    server.close();
  }
});

test('Danh mục: icon phải là tên kebab-case có trong thư viện Lucide, color_icon dạng #RRGGBB', async () => {
  const { server, request } = await startServer();
  try {
    const created = await request('', { method: 'POST', body: { category_name: 'Điện nước', icon: ' droplets ', color_icon: '#1E88E5' } });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.category.icon, 'droplets');
    assert.equal(created.body.data.category.color_icon, '#1e88e5');
    const id = created.body.data.category.category_id;

    // Tên PascalCase, icon không tồn tại, URL/HTML và màu sai định dạng đều bị từ chối.
    for (const body of [{ icon: 'Droplets' }, { icon: 'khong-co-icon-nay' }, { icon: '<svg>' }, { icon: 'constructor' },
      { icon: 1 }, { color_icon: 'red' }, { color_icon: '#fff' }, { color_icon: '#12345g' }]) {
      assert.equal((await request(`/${id}`, { method: 'PATCH', body })).status, 400, JSON.stringify(body));
    }
    const changed = await request(`/${id}`, { method: 'PATCH', body: { icon: 'washing-machine' } });
    assert.equal(changed.body.data.category.icon, 'washing-machine');
    assert.equal(changed.body.data.category.color_icon, '#1e88e5');
    // null hoặc chuỗi rỗng = bỏ icon/màu.
    const cleared = await request(`/${id}`, { method: 'PATCH', body: { icon: '', color_icon: null } });
    assert.equal(cleared.body.data.category.icon, null);
    assert.equal(cleared.body.data.category.color_icon, null);
  } finally {
    server.close();
  }
});

test('Danh mục: không có xóa cứng, chỉ xóa mềm qua bật/tắt', async () => {
  const { fake, server, request } = await startServer();
  try {
    for (const role of ['ADMIN', 'MANAGER']) {
      assert.equal((await request('/3', { method: 'DELETE', role })).status, 404);
    }
    assert.ok(fake.categories.has('3'));
  } finally {
    server.close();
  }
});

test('Danh mục: lỗi UNIQUE ở DB khi hai request cùng tạo trả 409', async () => {
  const fake = createFakeRepository();
  fake.repository.insertCategory = async () => {
    throw Object.assign(new Error('duplicate'), { name: 'SequelizeUniqueConstraintError' });
  };
  const service = createServiceCategoryService({ transaction: async (work) => work({}), repository: () => fake.repository });
  await assert.rejects(service.createCategory({ category_name: 'Mới' }), { status: 409, code: 'CATEGORY_NAME_CONFLICT' });
});

test('/service-categories: khách chỉ thấy danh mục đang bật; người có category.read/category.manage thấy cả danh mục đã ẩn', async () => {
  const { server, request } = await startServer();
  const get = (path, role) => request(path, { role, prefix: '/service-categories' });
  try {
    for (const role of [null, 'CUSTOMER']) {
      const list = await get('', role);
      assert.equal(list.status, 200, String(role));
      assert.deepEqual(list.body.data.items.map((c) => c.category_id), [2, 1]);
      // Không lách được bằng is_active=false.
      assert.deepEqual((await get('?is_active=false', role)).body.data.items.map((c) => c.category_id), [2, 1]);
      assert.equal((await get('/3', role)).status, 404, String(role));
      const detail = await get('/1', role);
      assert.equal(detail.status, 200, String(role));
      // Khách chỉ thấy dịch vụ đang bật của danh mục.
      assert.deepEqual(detail.body.data.category.services.map((s) => s.service_id), [10], String(role));
    }
    for (const role of ['ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN']) {
      assert.deepEqual((await get('', role)).body.data.items.map((c) => c.category_id), [3, 2, 1]);
      assert.equal((await get('/3', role)).body.data.category.is_active, false);
    }
    const body = { category_name: 'Điện nước' };
    assert.equal((await request('', { method: 'POST', role: null, body, prefix: '/service-categories' })).status, 401);
    // category.read chỉ xem: OFFICE_STAFF/TECHNICIAN không tạo/sửa được.
    for (const role of ['OFFICE_STAFF', 'TECHNICIAN']) {
      assert.equal((await request('', { method: 'POST', role, body, prefix: '/service-categories' })).status, 403, role);
      assert.equal((await request('/1', { method: 'PATCH', role, body, prefix: '/service-categories' })).status, 403, role);
    }
    assert.equal((await request('', { method: 'POST', role: 'MANAGER', body, prefix: '/service-categories' })).status, 201);
  } finally {
    server.close();
  }
});
