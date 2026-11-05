import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTechnicianSpecialtyService } from '../src/modules/technician-specialties/technician-specialty.service.js';

const tokens = { ADMIN: 'a'.repeat(64), MANAGER: 'b'.repeat(64), TECHNICIAN: 'c'.repeat(64) };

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
  const accounts = { [tokens.ADMIN]: '1', [tokens.MANAGER]: '2', [tokens.TECHNICIAN]: '11' };
  const roles = { [tokens.ADMIN]: 'ADMIN', [tokens.MANAGER]: 'MANAGER', [tokens.TECHNICIAN]: 'TECHNICIAN' };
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

test('Chuyên môn thợ: chỉ ADMIN, đọc và lỗi tài khoản', async () => {
  const { service } = createFake();
  const { server, request } = await startServer(service);
  try {
    assert.equal((await request('/11/specialties', { role: null })).status, 401);
    for (const role of ['MANAGER', 'TECHNICIAN']) {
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
    assert.equal((await request('/abc/specialties')).status, 400);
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
  await assert.rejects(put('12', ['1']), { status: 400, code: 'TECHNICIAN_INACTIVE' });
  await assert.rejects(put('99', ['1']), { status: 404, code: 'ACCOUNT_NOT_FOUND' });
  await assert.rejects(put('11', ['1', '42']), { status: 404, code: 'CATEGORY_NOT_FOUND' });
  // Danh mục đang tắt không được gán mới (ở đây thợ 11 bỏ 3 rồi gán lại).
  await put('11', []);
  await assert.rejects(put('11', ['3']), { status: 400, code: 'CATEGORY_INACTIVE' });
  for (const body of [{}, { category_ids: 'x' }, { category_ids: ['abc'] }, { category_ids: Array(101).fill('1') }]) {
    await assert.rejects(service.replaceSpecialties('1', '11', body), { status: 400 }, JSON.stringify(body));
  }
  // Lỗi khi thêm sau khi đã gỡ: rollback, danh sách cũ còn nguyên.
  await put('11', ['1']);
  state.failInsert = true;
  await assert.rejects(put('11', ['2']), /insert failed/);
  assert.deepEqual(links().map((link) => link.category_id), ['1']);
});
