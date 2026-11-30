import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTechnicianSpecialtyService } from '../src/modules/technician-specialties/technician-specialty.service.js';

const tokens = { ADMIN: 'a'.repeat(64), MANAGER: 'b'.repeat(64), TECHNICIAN: 'c'.repeat(64), OFFICE_STAFF: 'd'.repeat(64) };

// Repository giả: transaction sao lưu/khôi phục dữ liệu để kiểm tra rollback khi lỗi giữa chừng.
function createFake() {
  const accounts = new Map([
    ['1', { user_id: '1', role_code: 'ADMIN', account_status: 'ACTIVE' }],
    ['11', { user_id: '11', role_code: 'TECHNICIAN', account_status: 'ACTIVE' }],
    ['12', { user_id: '12', role_code: 'TECHNICIAN', account_status: 'LOCKED' }],
    ['13', { user_id: '13', role_code: 'CUSTOMER', account_status: 'ACTIVE' }],
  ]);
  const categories = new Map([
    ['1', { category_id: '1', category_name: 'Điện lạnh', is_active: true }],
    ['2', { category_id: '2', category_name: 'Máy giặt', is_active: true }],
    ['3', { category_id: '3', category_name: 'Ngừng kinh doanh', is_active: false }],
  ]);
  let links = [{ technician_id: '11', category_id: '3', maintained_by: '7', created_at: '2026-11-01 00:00:00', updated_at: '2026-11-01 00:00:00' }];
  const state = { failInsert: false, accountLocks: 0, categoryLocks: [] };
  const repository = {
    async findTechnicianAccount(id, { forUpdate } = {}) {
      if (forUpdate) state.accountLocks += 1;
      return accounts.get(String(id)) ?? null;
    },
    async listSpecialties(technicianId) {
      return links.filter((link) => link.technician_id === technicianId)
        .sort((a, b) => Number(a.category_id) - Number(b.category_id))
        .map((link) => ({ ...link, category: { category_name: categories.get(link.category_id).category_name,
          is_active: categories.get(link.category_id).is_active } }));
    },
    async findCategoriesForAssignment(ids) {
      state.categoryLocks.push([...ids]);
      return ids.map((id) => categories.get(id)).filter(Boolean);
    },
    async removeSpecialties(technicianId, ids) {
      links = links.filter((link) => !(link.technician_id === technicianId && ids.includes(link.category_id)));
    },
    async addSpecialties(technicianId, ids, maintainedBy) {
      if (state.failInsert) throw new Error('insert failed');
      for (const id of ids) links.push({ technician_id: technicianId, category_id: id, maintained_by: maintainedBy,
        created_at: '2026-11-06 00:00:00', updated_at: '2026-11-06 00:00:00' });
    },
  };
  const services = new Map([
    ['5', { service_id: '5', category_id: '1', is_active: true }],
    ['6', { service_id: '6', category_id: '3', is_active: true }],
    ['7', { service_id: '7', category_id: '1', is_active: false }],
    ['8', { service_id: '8', category_id: '2', is_active: true }],
  ]);
  const profiles = new Map([['11', { full_name: 'Thợ Một', phone: '0901', work_area: 'Q1', ava_storage_reference: null }]]);
  repository.findServiceWithCategory = async (id) => {
    const row = services.get(String(id));
    return row ? { ...row, category: categories.get(row.category_id) } : null;
  };
  // Mô phỏng truy vấn thật: role TECHNICIAN, tài khoản ACTIVE, có liên kết với danh mục.
  repository.listTechniciansByCategory = async (categoryId) => [...accounts.values()]
    .filter((a) => a.role_code === 'TECHNICIAN' && a.account_status === 'ACTIVE')
    .filter((a) => links.some((l) => l.technician_id === a.user_id && l.category_id === categoryId))
    .map((a) => ({ user_id: a.user_id, username: 'tech' + a.user_id, profile: profiles.get(a.user_id) ?? {} }));
  const transaction = async (work) => {
    const saved = structuredClone(links);
    try {
      const result = await work({});
      return result;
    } catch (error) {
      links = saved;
      throw error;
    }
  };
  const service = createTechnicianSpecialtyService({ transaction, repository: () => repository });
  return { service, state, links: () => links };
}

async function startServer(service) {
  const accounts = { [tokens.ADMIN]: '1', [tokens.MANAGER]: '2', [tokens.TECHNICIAN]: '11', [tokens.OFFICE_STAFF]: '3' };
  const roles = { [tokens.ADMIN]: 'ADMIN', [tokens.MANAGER]: 'MANAGER', [tokens.TECHNICIAN]: 'TECHNICIAN', [tokens.OFFICE_STAFF]: 'OFFICE_STAFF' };
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return { user_id: accounts[token], account_status: 'ACTIVE', role: { role_code: roles[token] } };
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const server = createApp({ sessionService, technicianSpecialtyService: service }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/admin/technicians`;
  async function request(path, { method = 'GET', role = 'ADMIN', body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (role) headers.Authorization = `Bearer ${tokens[role]}`;
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  return { server, request };
}

test('Chuyên môn thợ: ADMIN, MANAGER (specialty.manage theo ma trận VPS 17/11/2026), đọc và lỗi tài khoản', async () => {
  const { service } = createFake();
  const { server, request } = await startServer(service);
  try {
    assert.equal((await request('/11/specialties', { role: null })).status, 401);
    assert.equal((await request('/11/specialties', { role: 'MANAGER' })).status, 200);
    for (const role of ['OFFICE_STAFF', 'TECHNICIAN']) {
      assert.equal((await request('/11/specialties', { role })).status, 403, role);
      assert.equal((await request('/11/specialties', { method: 'PUT', role, body: { category_ids: [] } })).status, 403, role);
    }
    const read = await request('/11/specialties');
    assert.equal(read.status, 200);
    assert.equal(read.body.code, 'SPECIALTIES_RETRIEVED');
    assert.deepEqual(read.body.data, { technician_id: 11, specialties: [{
      technician_id: 11, category_id: 3, category_name: 'Ngừng kinh doanh', category_is_active: false, maintained_by: 7,
      created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z',
    }] });
    assert.equal((await request('/99/specialties')).body.code, 'ACCOUNT_NOT_FOUND');
    assert.equal((await request('/13/specialties')).body.code, 'NOT_TECHNICIAN');
    for (const bad of ['/abc', '/0', '/07']) {
      const res = await request(`${bad}/specialties`);
      assert.equal(res.status, 400, bad);
      assert.equal(res.body.errors[0].field, 'user_id', bad);
    }
  } finally {
    server.close();
  }
});

test('Chuyên môn thợ: PUT thay thế toàn bộ, giữ liên kết cũ của danh mục đã tắt, maintained_by lấy từ ADMIN', async () => {
  const { service, state, links } = createFake();
  const { server, request } = await startServer(service);
  try {
    // Giữ danh mục 3 (đã tắt) vì đã gán từ trước; thêm 1, 2 (trùng ID được gộp).
    const put = await request('/11/specialties', { method: 'PUT', body: { category_ids: ['3', 1, '2', '1'], maintained_by: undefined } });
    assert.equal(put.status, 200);
    assert.equal(put.body.code, 'SPECIALTIES_UPDATED');
    assert.deepEqual(put.body.data.specialties.map((s) => [s.category_id, s.maintained_by]), [[1, 1], [2, 1], [3, 7]]);
    assert.ok(state.accountLocks > 0);
    assert.deepEqual(state.categoryLocks.at(-1), ['1', '2']);
    // FE không được gửi maintained_by.
    assert.equal((await request('/11/specialties', { method: 'PUT', body: { category_ids: [], maintained_by: '5' } })).status, 400);
    // Bỏ 1 và 3: không cần kiểm tra danh mục khi chỉ gỡ.
    const removed = await request('/11/specialties', { method: 'PUT', body: { category_ids: ['2'] } });
    assert.deepEqual(removed.body.data.specialties.map((s) => s.category_id), [2]);
    // [] là bỏ toàn bộ.
    assert.deepEqual((await request('/11/specialties', { method: 'PUT', body: { category_ids: [] } })).body.data.specialties, []);
    assert.deepEqual(links(), []);
  } finally {
    server.close();
  }
});

test('Chuyên môn thợ: từ chối sai role/không ACTIVE/danh mục không hợp lệ và rollback khi lỗi giữa chừng', async () => {
  const { service, state, links } = createFake();
  const put = (userId, categoryIds) => service.replaceSpecialties('1', userId, { category_ids: categoryIds });
  await assert.rejects(put('13', ['1']), { status: 400, code: 'NOT_TECHNICIAN' });
  await assert.rejects(put('12', ['1']), { status: 409, code: 'TECHNICIAN_INACTIVE' });
  await assert.rejects(put('99', ['1']), { status: 404, code: 'ACCOUNT_NOT_FOUND' });
  await assert.rejects(put('11', ['1', '42']), { status: 404, code: 'CATEGORY_NOT_FOUND' });
  // Danh mục đang tắt không được gán mới (ở đây thợ 11 bỏ 3 rồi gán lại).
  await put('11', []);
  await assert.rejects(put('11', ['3']), { status: 409, code: 'CATEGORY_INACTIVE' });
  for (const body of [{}, { category_ids: 'x' }, { category_ids: ['abc'] }, { category_ids: Array(101).fill('1') }]) {
    await assert.rejects(service.replaceSpecialties('1', '11', body), { status: 400 }, JSON.stringify(body));
  }
  // Lỗi khi thêm sau khi đã gỡ: rollback, danh sách cũ còn nguyên.
  await put('11', ['1']);
  state.failInsert = true;
  await assert.rejects(put('11', ['2']), /insert failed/);
  assert.deepEqual(links().map((link) => link.category_id), ['1']);
});

test('Thợ theo dịch vụ: lấy category_id của dịch vụ rồi tìm thợ được nối với danh mục đó', async () => {
  const { service } = createFake();
  const roleTokens = { ADMIN: 'a'.repeat(64), MANAGER: 'b'.repeat(64), OFFICE_STAFF: 'd'.repeat(64),
    TECHNICIAN: 'c'.repeat(64), CUSTOMER: 'e'.repeat(64) };
  const sessionService = {
    async authenticate(token) {
      const role = Object.keys(roleTokens).find((key) => roleTokens[key] === token);
      if (role) return { user_id: '1', account_status: 'ACTIVE', role: { role_code: role } };
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const server = createApp({ sessionService, technicianSpecialtyService: service }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/services`;
  const get = async (path, role = 'ADMIN') => {
    const headers = role ? { Authorization: `Bearer ${roleTokens[role]}` } : {};
    const response = await fetch(base + path, { headers });
    return { status: response.status, body: await response.json() };
  };
  try {
    assert.equal((await get('/5/technicians', null)).status, 401);
    // specialty.read theo ma trận VPS 17/11/2026: ADMIN, MANAGER (văn phòng giao thợ dùng /office/requests/:id/candidates).
    for (const role of ['OFFICE_STAFF', 'TECHNICIAN', 'CUSTOMER']) assert.equal((await get('/5/technicians', role)).status, 403, role);
    // Route công khai /services/:id không bị guard của route mới chặn.
    assert.notEqual((await get('/5', null)).status, 401);

    // Gán thợ 11 vào danh mục 1 của dịch vụ 5.
    await service.replaceSpecialties('1', '11', { category_ids: ['1'] });
    for (const role of ['ADMIN', 'MANAGER']) {
      const result = await get('/5/technicians', role);
      assert.equal(result.status, 200, role);
      assert.equal(result.body.code, 'SERVICE_TECHNICIANS_RETRIEVED');
      assert.deepEqual(result.body.data, { service_id: 5, category_id: 1, category_name: 'Điện lạnh', technicians: [{
        user_id: 11, username: 'tech11', full_name: 'Thợ Một', phone: '0901', work_area: 'Q1', avatar_url: null,
      }] });
    }
    // Danh mục không có thợ nào -> danh sách rỗng, không suy ra từ tên dịch vụ.
    assert.deepEqual((await get('/8/technicians')).body.data.technicians, []);
    // Dịch vụ tắt, danh mục tắt, không tồn tại -> 404; ID sai -> 400.
    for (const id of ['6', '7', '99']) assert.equal((await get(`/${id}/technicians`)).body.code, 'SERVICE_NOT_FOUND', id);
    for (const bad of ['/abc', '/0', '/07']) assert.equal((await get(`${bad}/technicians`)).status, 400, bad);
  } finally {
    server.close();
  }
});
