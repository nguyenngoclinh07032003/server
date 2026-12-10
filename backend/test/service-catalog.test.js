import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createServiceCatalogService } from '../src/modules/service-catalog/service-catalog.service.js';
import { toAdminService } from '../src/modules/service-catalog/service-catalog.mapper.js';
import { createImageStorage } from '../src/shared/utils/image-storage.js';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ExcelJS from 'exceljs';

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
    async listAllServices() {
      return [...services.values()].sort((a, b) => Number(a.service_id) - Number(b.service_id)).map(withCategory);
    },
    async listImages(serviceIds) {
      const ids = [].concat(serviceIds).map(String);
      return [...images.values()].filter((row) => ids.includes(row.service_id))
        .sort((a, b) => Number(a.service_id) - Number(b.service_id) || a.sort_order - b.sort_order || a.image_id - b.image_id);
    },
    async findImage(serviceId, imageId) {
      const row = images.get(Number(imageId));
      return row && row.service_id === String(serviceId) ? row : null;
    },
    async insertImages(rows) {
      return rows.map((row) => {
        const created = { ...row, service_id: String(row.service_id), image_id: nextImageId++ };
        images.set(created.image_id, created);
        return created;
      });
    },
    async clearPrimaryImage(serviceId) {
      for (const row of images.values()) if (row.service_id === String(serviceId)) row.is_primary = false;
    },
    async updateImage(imageId, fields) { Object.assign(images.get(Number(imageId)), fields); },
    async deleteImage(imageId) { images.delete(Number(imageId)); },
    async getServiceStats(serviceId) { return stats.get(String(serviceId)) ?? { booking_count: '0', rating_average: null, rating_count: '0' }; },
  };
  const images = new Map();
  let nextImageId = 1;
  const stats = new Map([['1', { booking_count: '12', rating_average: '4.5', rating_count: '8' }]]);
  return { repository, categories, services, images, calls };
}

async function startServer(serviceCatalogService, { mediaDir } = {}) {
  const accounts = Object.fromEntries(Object.entries(tokens).map(([role, token], index) => [token, {
    user_id: String(index + 1), username: role.toLowerCase(), account_status: 'ACTIVE', role: { role_code: role },
  }]));
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const server = createApp({ sessionService, serviceCatalogService, mediaDir }).listen(0, '127.0.0.1');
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

// Ảnh lưu thật (nén bằng sharp) vào thư mục tạm riêng của mỗi test.
function setup() {
  const fake = createFakeRepository();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'hrmss-test-'));
  const storage = createImageStorage({ rootDir: uploadDir });
  const service = createServiceCatalogService({ transaction: async (work) => work({}), repository: () => fake.repository, storage });
  return { fake, service, uploadDir };
}

test('Management services: nhân viên có service.read được xem, chỉ ADMIN/MANAGER được ghi; alias /admin/services vẫn chạy', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    const anonymous = await request('', { role: null });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.code, 'UNAUTHENTICATED');
    // CUSTOMER: không xem, không ghi. OFFICE_STAFF/TECHNICIAN có service.read: xem được, ghi 403.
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
    assert.equal((await request('', { role: 'OFFICE_STAFF', prefix: '/admin/services' })).status, 200);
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
      service_id: 1, service_name: 'Vệ sinh điều hòa', base_price: '180000.00', warranty_days: null, is_active: true,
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
      [{ category_id: '1', service_name: 'Giá âm', base_price: -1 }, 'base_price', 'Service price must not be negative.'],
      [{ category_id: '1', service_name: 'Giá âm chuỗi', base_price: '-0.01' }, 'base_price', 'Service price must not be negative.'],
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
        primary_image_url: null,
        service_id: 1, category_id: 1, category_name: 'Điện lạnh', category_type_icon: 'may-lanh', category_icon: 'air-vent',
        category_color_icon: '#1e88e5', service_name: 'Vệ sinh điều hòa',
        base_price: '180000.00', warranty_days: null,
      });
    }
    // Ảnh đại diện cho thẻ app: ưu tiên ảnh is_primary, chưa chọn thì ảnh đầu tiên theo sort_order; không ảnh -> null.
    const key = (n) => `services/${String(n).repeat(8)}-0000-4000-8000-000000000000.webp`;
    fake.images.set(901, { image_id: 901, service_id: '1', storage_key: key(1), is_primary: false, sort_order: 0 });
    fake.images.set(902, { image_id: 902, service_id: '1', storage_key: key(2), is_primary: true, sort_order: 1 });
    fake.images.set(903, { image_id: 903, service_id: '3', storage_key: key(3), is_primary: false, sort_order: 1 });
    fake.images.set(904, { image_id: 904, service_id: '3', storage_key: key(4), is_primary: false, sort_order: 0 });
    const withImages = await (await fetch(base + '/customer/services')).json();
    assert.deepEqual(withImages.data.items.map((s) => [s.service_id, s.primary_image_url]), [
      [1, `/api/v1/media/${key(2)}`],
      [3, `/api/v1/media/${key(4)}`],
    ]);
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
        base_price: '180000.00', warranty_days: null, is_active: true, category_name: 'Điện lạnh', category_description: null, category_type_icon: 'may-lanh',
        category_icon: 'air-vent', category_color_icon: '#1e88e5',
        images: [], booking_count: 12, rating: { average: 4.5, count: 8 },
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

test('/services: khách xem bản công khai; người có service.read/service.manage thấy cả dịch vụ đã ẩn; ghi cần service.manage', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  const get = (path, role) => request(path, { role, prefix: '/services' });
  try {
    // Khách, CUSTOMER: chỉ thấy dịch vụ đang bật.
    for (const role of [null, 'CUSTOMER']) {
      const list = await get('', role);
      assert.equal(list.status, 200, String(role));
      assert.equal(list.body.code, 'SERVICE_CATALOG');
      assert.deepEqual(list.body.data.items.map((s) => s.service_id), [1, 3]);
      assert.equal((await get('/2', role)).status, 404, String(role));
    }
    // Token hết hạn/sai không làm hỏng API công khai.
    const stale = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/services`, {
      headers: { Authorization: 'Bearer ' + 'f'.repeat(64) },
    });
    assert.equal(stale.status, 200);

    // Nhân viên (service.read hoặc service.manage): bản quản trị có phân trang, gồm dịch vụ đã ẩn và dịch vụ thuộc danh mục đã tắt.
    for (const role of ['ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN']) {
      const list = await get('', role);
      assert.equal(list.body.code, 'SERVICES_RETRIEVED');
      assert.deepEqual(list.body.data.items.map((s) => s.service_id), [4, 3, 2, 1]);
      const hidden = await get('?is_active=false', role);
      assert.deepEqual(hidden.body.data.items.map((s) => s.service_id), [4, 2]);
      const detail = await get('/2', role);
      assert.equal(detail.status, 200);
      assert.equal(detail.body.data.service.is_active, false);
    }

    // Ghi: chưa đăng nhập 401, không có quyền 403, MANAGER được tạo/sửa/bật tắt.
    const body = { category_id: '1', service_name: 'Thay tụ quạt', base_price: '90000' };
    assert.equal((await request('', { method: 'POST', role: null, body, prefix: '/services' })).status, 401);
    for (const role of ['CUSTOMER', 'OFFICE_STAFF', 'TECHNICIAN']) {
      assert.equal((await request('', { method: 'POST', role, body, prefix: '/services' })).status, 403, role);
      assert.equal((await request('/1/status', { method: 'PATCH', role, body: { is_active: false }, prefix: '/services' })).status, 403, role);
    }
    const created = await request('', { method: 'POST', role: 'MANAGER', body, prefix: '/services' });
    assert.equal(created.status, 201);
    const id = created.body.data.service.service_id;
    assert.equal((await request(`/${id}`, { method: 'PATCH', role: 'MANAGER', body: { base_price: '95000' }, prefix: '/services' })).status, 200);
    assert.equal((await request(`/${id}/status`, { method: 'PATCH', role: 'MANAGER', body: { is_active: false }, prefix: '/services' })).status, 200);
  } finally {
    server.close();
  }
});

// Ảnh PNG thật, lớn hơn khung 1600px để kiểm tra nén/thu nhỏ.
const makePng = (width = 2400, height = 1200) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 60, b: 40 } } }).png().toBuffer();

async function upload(origin, urlPath, { role = 'MANAGER', field = 'files', files = [] } = {}) {
  const form = new FormData();
  for (const { buffer, name, type = 'image/png' } of files) form.append(field, new Blob([buffer], { type }), name);
  const response = await fetch(origin + urlPath, { method: 'POST', headers: { Authorization: `Bearer ${tokens[role]}` }, body: form });
  return { status: response.status, body: await response.json() };
}

async function importFile(origin, buffer, role = 'MANAGER') {
  const form = new FormData();
  form.append('file', new Blob([buffer]), 'services.xlsx');
  const response = await fetch(origin + '/services/import', { method: 'POST', headers: { Authorization: `Bearer ${tokens[role]}` }, body: form });
  return { status: response.status, body: await response.json() };
}

// Tạo file import giống người dùng tự soạn: header là key, ảnh dán vào ô cột new_images.
// extraKeys: thêm cột (vd warranty_days); mặc định là mẫu cũ chưa có cột bảo hành.
async function makeImportBook(rows, extraKeys = []) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('services');
  const keys = ['service_id', 'category_id', 'service_name', 'description', 'base_price', 'is_active', ...extraKeys, 'new_images'];
  sheet.addRow(keys);
  for (const row of rows) {
    const added = sheet.addRow(keys.map((key) => (key === 'new_images' ? null : row[key] ?? null)));
    if (row.newImage) {
      const imageId = book.addImage({ buffer: row.newImage, extension: 'png' });
      sheet.addImage(imageId, { tl: { col: keys.indexOf('new_images'), row: added.number - 1 }, ext: { width: 60, height: 60 } });
    }
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

test('Ảnh dịch vụ: nén WebP, lưu thư mục upload, URL xem được, đặt đại diện, xóa', async () => {
  const { fake, service, uploadDir } = setup();
  const { server, request } = await startServer(service, { mediaDir: uploadDir });
  const host = `http://127.0.0.1:${server.address().port}`;
  const origin = host + '/api/v1';
  try {
    const png = await makePng();
    // Không có quyền / không phải ảnh / không gửi file / dịch vụ không tồn tại.
    assert.equal((await upload(origin, '/services/1/images', { role: 'CUSTOMER', files: [{ buffer: png, name: 'a.png' }] })).status, 403);
    const notImage = await upload(origin, '/services/1/images', { files: [{ buffer: Buffer.from('xin chào thế giới'), name: 'a.png' }] });
    assert.equal(notImage.status, 415);
    assert.equal((await upload(origin, '/services/1/images', { files: [] })).status, 400);
    assert.equal((await upload(origin, '/services/999/images', { files: [{ buffer: png, name: 'a.png' }] })).status, 404);
    assert.equal(existsSync(path.join(uploadDir, 'services')), false);

    const uploaded = await upload(origin, '/services/1/images', { files: [{ buffer: png, name: 'a.png' }, { buffer: png, name: 'b.png' }] });
    assert.equal(uploaded.status, 201);
    const [first, second] = uploaded.body.data.images;
    assert.equal(first.is_primary, true);
    assert.equal(second.is_primary, false);
    assert.deepEqual([first.width, first.height], [1600, 800]);
    assert.match(first.image_url, /^\/api\/v1\/media\/services\/1\/[0-9a-f-]{36}\.webp$/);
    // Không trả storage_key nội bộ.
    assert.equal('storage_key' in first, false);
    const stored = [...fake.images.values()][0];
    assert.equal(stored.mime_type, 'image/webp');
    assert.ok(stored.file_size < png.length);

    const media = await fetch(host + first.image_url);
    assert.equal(media.status, 200);
    assert.equal(media.headers.get('content-type'), 'image/webp');
    assert.equal((await sharp(Buffer.from(await media.arrayBuffer())).metadata()).format, 'webp');
    assert.equal((await fetch(host + '/api/v1/media/../package.json')).status, 404);

    // Chi tiết công khai trả gallery.
    const detail = await (await fetch(origin + '/services/1')).json();
    assert.deepEqual(detail.data.service.images.map((i) => i.image_id), [first.image_id, second.image_id]);

    // Đặt ảnh 2 làm đại diện.
    const primary = await request(`/1/images/${second.image_id}`, { method: 'PATCH', role: 'MANAGER', body: { is_primary: true }, prefix: '/services' });
    assert.equal(primary.status, 200);
    assert.deepEqual(primary.body.data.images.map((i) => i.is_primary), [false, true]);
    for (const body of [{}, { is_primary: false }, { sort_order: -1 }, { extra: 1 }]) {
      assert.equal((await request(`/1/images/${second.image_id}`, { method: 'PATCH', body, prefix: '/services' })).status, 400, JSON.stringify(body));
    }
    assert.equal((await request(`/3/images/${second.image_id}`, { method: 'PATCH', body: { is_primary: true }, prefix: '/services' })).status, 404);

    // Xóa ảnh đại diện: ảnh còn lại thành đại diện, file bị xóa khỏi thư mục.
    const fileOfSecond = path.join(uploadDir, ...second.image_url.replace('/api/v1/media/', '').split('/'));
    assert.equal(existsSync(fileOfSecond), true);
    const deleted = await request(`/1/images/${second.image_id}`, { method: 'DELETE', prefix: '/services' });
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body.data.images.map((i) => [i.image_id, i.is_primary]), [[first.image_id, true]]);
    assert.equal(existsSync(fileOfSecond), false);
    assert.equal((await request(`/1/images/${second.image_id}`, { method: 'DELETE', prefix: '/services' })).status, 404);

    // Giới hạn 10 ảnh mỗi dịch vụ: vượt thì 409 và không để lại file rác.
    const folder = path.join(uploadDir, 'services', '1');
    const five = Array.from({ length: 5 }, (_, i) => ({ buffer: png, name: `${i}.png` }));
    assert.equal((await upload(origin, '/services/1/images', { files: five })).status, 201);
    const before = readdirSync(folder).length;
    const over = await upload(origin, '/services/1/images', { files: five });
    assert.equal(over.status, 409);
    assert.equal(over.body.code, 'IMAGE_LIMIT');
    assert.equal(readdirSync(folder).length, before);
    // Quá 5 file một lần.
    const six = Array.from({ length: 6 }, (_, i) => ({ buffer: png, name: `${i}.png` }));
    assert.equal((await upload(origin, '/services/2/images', { files: six })).status, 400);
  } finally {
    server.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }
});

// Gửi multipart gồm "data" (chuỗi JSON) + ảnh ở "files", như FE tạo/sửa dịch vụ kèm ảnh trong một lần lưu.
async function sendForm(origin, urlPath, { method = 'POST', role = 'MANAGER', data, files = [] } = {}) {
  const form = new FormData();
  if (data !== undefined) form.append('data', typeof data === 'string' ? data : JSON.stringify(data));
  for (const { buffer, name } of files) form.append('files', new Blob([buffer], { type: 'image/png' }), name);
  const response = await fetch(origin + urlPath, { method, headers: { Authorization: `Bearer ${tokens[role]}` }, body: form });
  return { status: response.status, body: await response.json() };
}

const countFiles = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).filter((name) => name.endsWith('.webp')).length : 0);

test('Tạo/sửa dịch vụ kèm ảnh trong một request: cùng transaction, lỗi thì không để lại file, JSON cũ vẫn chạy', async () => {
  const { fake, service, uploadDir } = setup();
  const { server, request } = await startServer(service, { mediaDir: uploadDir });
  const origin = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const png = await makePng();
    const two = [{ buffer: png, name: 'a.png' }, { buffer: png, name: 'b.png' }];

    // Tạo mới kèm 2 ảnh: ảnh đầu làm đại diện, file nằm trong thư mục của dịch vụ mới.
    const created = await sendForm(origin, '/services', {
      data: { category_id: '1', service_name: 'Lắp điều hòa', base_price: 350000 }, files: two,
    });
    assert.equal(created.status, 201);
    const { service_id: newId, images } = created.body.data.service;
    assert.equal(created.body.data.service.service_name, 'Lắp điều hòa');
    assert.deepEqual(images.map((i) => i.is_primary), [true, false]);
    assert.match(images[0].image_url, new RegExp(`^/api/v1/media/services/${newId}/[0-9a-f-]{36}\\.webp$`));
    assert.equal(countFiles(path.join(uploadDir, 'services', String(newId))), 2);

    // JSON như cũ vẫn chạy, response có images rỗng.
    const json = await request('', { method: 'POST', role: 'MANAGER', body: { category_id: '2', service_name: 'Sửa máy giặt', base_price: 200000 }, prefix: '/services' });
    assert.equal(json.status, 201);
    assert.deepEqual(json.body.data.service.images, []);

    // Lỗi sau khi đã ghi ảnh (trùng tên / danh mục tắt) hoặc ảnh giả: không tạo dịch vụ, không còn file rác.
    const before = { files: countFiles(uploadDir), services: fake.services.size };
    const duplicate = await sendForm(origin, '/services', { data: { category_id: '1', service_name: 'lắp điều hòa', base_price: 1 }, files: two });
    assert.equal(duplicate.status, 409);
    const inactive = await sendForm(origin, '/services', { data: { category_id: '3', service_name: 'Mới', base_price: 1 }, files: two });
    assert.equal(inactive.status, 409);
    const fake415 = await sendForm(origin, '/services', {
      data: { category_id: '1', service_name: 'Ảnh giả', base_price: 1 }, files: [{ buffer: Buffer.from('không phải ảnh'), name: 'x.png' }],
    });
    assert.equal(fake415.status, 415);
    assert.deepEqual({ files: countFiles(uploadDir), services: fake.services.size }, before);

    // "data" không phải JSON object, thiếu dữ liệu, sai quyền, quá 5 ảnh.
    for (const data of ['{bad json', '[1,2]', '"chuỗi"']) {
      const bad = await sendForm(origin, '/services', { data, files: two });
      assert.equal(bad.status, 400, data);
      assert.equal(bad.body.code, 'INVALID_UPLOAD');
    }
    assert.equal((await sendForm(origin, '/services', { files: two })).status, 400);
    assert.equal((await sendForm(origin, '/services', { role: 'CUSTOMER', data: { category_id: '1', service_name: 'X', base_price: 1 }, files: two })).status, 403);
    const six = Array.from({ length: 6 }, (_, i) => ({ buffer: png, name: `${i}.png` }));
    assert.equal((await sendForm(origin, '/services', { data: { category_id: '1', service_name: 'Sáu ảnh', base_price: 1 }, files: six })).status, 400);
    assert.equal(countFiles(uploadDir), before.files);

    // Sửa kèm ảnh: ảnh mới nối thêm, không đổi ảnh đại diện; chỉ gửi ảnh (không có "data") cũng được.
    const updated = await sendForm(origin, `/services/${newId}`, { method: 'PATCH', data: { base_price: 400000 }, files: [two[0]] });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.service.base_price, '400000.00');
    assert.deepEqual(updated.body.data.service.images.map((i) => i.is_primary), [true, false, false]);
    const imagesOnly = await sendForm(origin, `/services/${newId}`, { method: 'PATCH', files: [two[1]] });
    assert.equal(imagesOnly.status, 200);
    assert.equal(imagesOnly.body.data.service.images.length, 4);
    // Sửa lỗi (dịch vụ không tồn tại / không gửi gì): không để lại file.
    const filesBefore = countFiles(uploadDir);
    assert.equal((await sendForm(origin, '/services/999', { method: 'PATCH', files: [two[0]] })).status, 404);
    assert.equal((await sendForm(origin, `/services/${newId}`, { method: 'PATCH' })).status, 400);
    assert.equal(countFiles(uploadDir), filesBefore);
  } finally {
    server.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }
});

test('Excel: export kèm ảnh, import tạo/sửa + ảnh cột new_images, lỗi thì không ghi gì', async () => {
  const { fake, service, uploadDir } = setup();
  const { server, request } = await startServer(service, { mediaDir: uploadDir });
  const origin = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const png = await makePng(400, 300);
    await upload(origin, '/services/1/images', { files: [{ buffer: png, name: 'a.png' }] });

    // Export: người có service.read hoặc service.manage; gồm cả dịch vụ đã ẩn.
    assert.equal((await request('/export', { role: 'CUSTOMER', prefix: '/services' })).status, 403);
    const staffExport = await fetch(origin + '/services/export', { headers: { Authorization: `Bearer ${tokens.OFFICE_STAFF}` } });
    assert.equal(staffExport.status, 200);
    // Chỉ xem: không import được.
    assert.equal((await importFile(origin, Buffer.from('x'), 'OFFICE_STAFF')).status, 403);
    assert.equal((await request('/export', { role: null, prefix: '/services' })).status, 401);
    const exported = await fetch(origin + '/services/export', { headers: { Authorization: `Bearer ${tokens.MANAGER}` } });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-disposition'), /attachment; filename="services-\d{8}\.xlsx"/);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(await exported.arrayBuffer()));
    const sheet = book.getWorksheet('services');
    assert.equal(sheet.rowCount, 5);
    assert.equal(sheet.getRow(2).getCell(4).value, 'Vệ sinh điều hòa');
    assert.equal(sheet.getRow(1).getCell(7).value, 'warranty_days');
    assert.equal(sheet.getRow(2).getCell(7).value, null, 'dịch vụ không bảo hành: ô trống');
    assert.match(String(sheet.getRow(2).getCell(10).value), /^http:\/\/127\.0\.0\.1:\d+\/api\/v1\/media\/services\/1\//);
    assert.equal(sheet.getImages().length, 1);

    // Import lại đúng file vừa export: ảnh thu nhỏ ở cột image KHÔNG bị nhập thêm.
    const roundTrip = await importFile(origin, Buffer.from(await book.xlsx.writeBuffer()));
    assert.equal(roundTrip.status, 200);
    assert.deepEqual(roundTrip.body.data, { created: 0, updated: 4, images: 0 });
    assert.equal(fake.images.size, 1);

    // File có 1 dòng lỗi: báo đúng số dòng, không dòng nào được ghi.
    const servicesBefore = fake.services.size;
    const bad = await importFile(origin, await makeImportBook([
      { service_id: 1, category_id: 1, service_name: 'Vệ sinh điều hòa', base_price: 200000 },
      { category_id: 1, service_name: 'Dịch vụ mới', base_price: -5 },
    ]));
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
    assert.deepEqual(bad.body.errors.map((e) => e.field), ['row 3.base_price']);
    assert.equal(fake.services.get('1').base_price, '180000.00');
    assert.equal(fake.services.size, servicesBefore);

    // Hợp lệ: sửa dịch vụ 1, tạo dịch vụ mới kèm ảnh dán ở cột new_images.
    // Mẫu cũ không có cột warranty_days: giữ nguyên bảo hành đang có.
    fake.services.get('1').warranty_days = 60;
    const ok = await importFile(origin, await makeImportBook([
      { service_id: 1, category_id: 1, service_name: 'Vệ sinh điều hòa', base_price: 200000, is_active: 'có' },
      { category_id: 2, service_name: 'Thay dây curoa', description: 'Máy giặt cửa ngang', base_price: 150000, newImage: png },
    ]));
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.data, { created: 1, updated: 1, images: 1 });
    assert.equal(fake.services.get('1').base_price, '200000.00');
    assert.equal(fake.services.get('1').warranty_days, 60, 'không có cột warranty_days -> giữ nguyên');
    const created = [...fake.services.values()].find((s) => s.service_name === 'Thay dây curoa');
    assert.equal(created.category_id, '2');
    assert.deepEqual([...fake.images.values()].filter((i) => i.service_id === created.service_id).map((i) => i.is_primary), [true]);

    // Có cột warranty_days: số (hoặc chữ "90") -> đặt; ô trống -> không bảo hành; sai giá trị -> lỗi kèm số dòng.
    const withWarranty = await importFile(origin, await makeImportBook([
      { service_id: 1, category_id: 1, service_name: 'Vệ sinh điều hòa', base_price: 200000 },
      { category_id: 2, service_name: 'Sửa bo mạch máy giặt', base_price: 300000, warranty_days: '90' },
    ], ['warranty_days']));
    assert.equal(withWarranty.status, 200);
    assert.equal(fake.services.get('1').warranty_days, null, 'ô trống -> không bảo hành');
    assert.equal([...fake.services.values()].find((s) => s.service_name === 'Sửa bo mạch máy giặt').warranty_days, 90);
    const badWarranty = await importFile(origin, await makeImportBook([
      { category_id: 2, service_name: 'Dịch vụ lỗi', base_price: 1000, warranty_days: 0 },
    ], ['warranty_days']));
    assert.equal(badWarranty.status, 400);
    assert.deepEqual(badWarranty.body.errors.map((e) => e.field), ['row 2.warranty_days']);

    // Lỗi nghiệp vụ trong transaction (danh mục tắt) báo số dòng; ảnh đã ghi bị dọn.
    const countFiles = () => readdirSync(path.join(uploadDir, 'services'), { recursive: true }).filter((f) => String(f).endsWith('.webp')).length;
    const filesBefore = countFiles();
    const inactive = await importFile(origin, await makeImportBook([
      { category_id: 3, service_name: 'Sửa quạt mới', base_price: 1000, newImage: png },
    ]));
    assert.equal(inactive.status, 409);
    assert.match(inactive.body.message, /^Row 2: /);
    assert.equal(countFiles(), filesBefore);

    // Không phải file Excel / thiếu cột bắt buộc / không có quyền.
    assert.equal((await importFile(origin, Buffer.from('not an excel file at all'))).status, 415);
    const noColumns = new ExcelJS.Workbook();
    noColumns.addWorksheet('services').addRow(['service_name']);
    assert.equal((await importFile(origin, Buffer.from(await noColumns.xlsx.writeBuffer()))).status, 400);
    assert.equal((await importFile(origin, await makeImportBook([]), 'OFFICE_STAFF')).status, 403);
  } finally {
    server.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }
});

test('Quy trình mẫu: PUT /:id/procedure thay toàn bộ bước, chỉ service.manage, dữ liệu sai 400, dịch vụ không có 404', async () => {
  const { fake, service, uploadDir } = setup();
  // Bảng service_procedure_step giả: service_id -> các bước theo step_no.
  const procedures = new Map([['1', [{ step_no: 1, title: 'Cũ', items: [], require_photo: false, is_required: true }]]]);
  const replaced = [];
  fake.repository.listProcedureSteps = async (id) => procedures.get(String(id)) ?? [];
  fake.repository.replaceProcedureSteps = async (id, steps) => {
    replaced.push({ id: String(id), steps });
    procedures.set(String(id), steps);
  };
  const { server, request } = await startServer(service);
  try {
    const steps = [
      { title: '  Kiểm tra máy  ', items: ['Hỏi tình trạng', 'Chụp tem máy'], require_photo: true },
      { title: 'Vệ sinh dàn lạnh', is_required: false },
      { title: 'Chạy thử' },
      { title: 'Đo nhiệt độ gió', items: ['Nhiệt độ đạt'] },
      { title: 'Bàn giao' },
    ];
    const ok = await request('/1/procedure', { method: 'PUT', role: 'MANAGER', body: { steps } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.success, true);
    assert.equal(ok.body.code, 'SERVICE_PROCEDURE_UPDATED');
    assert.equal(ok.body.data.service_id, 1);
    assert.equal(ok.body.data.steps.length, 5);
    assert.deepEqual(ok.body.data.steps[0], { step_no: 1, title: 'Kiểm tra máy', items: ['Hỏi tình trạng', 'Chụp tem máy'], require_photo: true, is_required: true });
    assert.deepEqual(ok.body.data.steps[1], { step_no: 2, title: 'Vệ sinh dàn lạnh', items: [], require_photo: false, is_required: false });
    assert.deepEqual(ok.body.data.steps.map((s) => s.step_no), [1, 2, 3, 4, 5]);

    // Khách xem lại qua API công khai: đúng 5 bước vừa lưu.
    const pub = await request('/customer/services/1/procedure', { role: null, prefix: '' });
    assert.equal(pub.status, 200);
    assert.equal(pub.body.data.steps.length, 5);

    // Màn quản trị: GET /:id/procedure xem được cả dịch vụ đang ẩn (id 2) mà API công khai trả 404.
    const hiddenSaved = await request('/2/procedure', { method: 'PUT', role: 'MANAGER', body: { steps: [{ title: 'Nạp gas' }] } });
    assert.equal(hiddenSaved.status, 200);
    assert.equal((await request('/customer/services/2/procedure', { role: null, prefix: '' })).status, 404);
    for (const role of ['MANAGER', 'OFFICE_STAFF']) {
      const admin = await request('/2/procedure', { role });
      assert.equal(admin.status, 200, role);
      assert.equal(admin.body.code, 'SERVICE_PROCEDURE_RETRIEVED');
      assert.deepEqual(admin.body.data, { service_id: 2, steps: hiddenSaved.body.data.steps });
    }
    assert.equal((await request('/2/procedure', { role: 'CUSTOMER' })).status, 403);
    assert.equal((await request('/2/procedure', { role: null })).status, 401);
    assert.equal((await request('/999/procedure', {})).status, 404);

    // Mảng rỗng = xóa quy trình.
    const cleared = await request('/1/procedure', { method: 'PUT', body: { steps: [] } });
    assert.equal(cleared.status, 200);
    assert.deepEqual(cleared.body.data.steps, []);

    // Không có service.manage -> 403; chưa đăng nhập -> 401.
    assert.equal((await request('/1/procedure', { method: 'PUT', role: 'OFFICE_STAFF', body: { steps } })).status, 403);
    assert.equal((await request('/1/procedure', { method: 'PUT', role: 'CUSTOMER', body: { steps } })).status, 403);
    assert.equal((await request('/1/procedure', { method: 'PUT', role: null, body: { steps } })).status, 401);

    // Dữ liệu sai -> 400, không ghi gì.
    const before = replaced.length;
    for (const body of [
      {},
      { steps: [{ title: '' }] },
      { steps: [{ title: 'a'.repeat(201) }] },
      { steps: [{ title: 'Bước', items: [''] }] },
      { steps: [{ title: 'Bước', extra: 1 }] },
      { steps: Array.from({ length: 31 }, (_, i) => ({ title: `Bước ${i + 1}` })) },
    ]) {
      const bad = await request('/1/procedure', { method: 'PUT', body });
      assert.equal(bad.status, 400, JSON.stringify(body).slice(0, 80));
      assert.equal(bad.body.success, false);
      assert.equal(bad.body.code, 'VALIDATION_ERROR');
    }
    assert.equal(replaced.length, before);

    assert.equal((await request('/abc/procedure', { method: 'PUT', body: { steps } })).status, 400);
    const missing = await request('/999/procedure', { method: 'PUT', body: { steps } });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'SERVICE_NOT_FOUND');
  } finally {
    server.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }
});
