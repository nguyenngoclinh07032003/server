import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createLocationsService, normalizeServiceAddress, findHanoiWard } from '../src/modules/locations/locations.service.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';

const CUSTOMER = 'c1'.repeat(32);

test('Danh mục Hà Nội sau sáp nhập: 126 phường/xã (51 phường, 75 xã), tìm không dấu', () => {
  const svc = createLocationsService();
  const all = svc.listHanoiWards();
  assert.equal(all.province.name, 'Thành phố Hà Nội');
  assert.equal(all.effective_from, '2025-07-01');
  assert.equal(all.total, 126);
  assert.equal(svc.listHanoiWards({ type: 'phường' }).total, 51);
  assert.equal(svc.listHanoiWards({ type: 'xã' }).total, 75);
  // Không còn cấp quận/huyện.
  assert.ok(all.items.every((w) => w.name.startsWith('Phường ') || w.name.startsWith('Xã ')));

  const found = svc.listHanoiWards({ q: 'cau giay' });
  assert.deepEqual(found.items.map((w) => w.name), ['Phường Cầu Giấy']);
  assert.deepEqual(svc.listHanoiWards({ q: 'ĐỐNG ĐA' }).items.map((w) => w.code), [235]);
  assert.equal(svc.listHanoiWards({ q: 'quận 1' }).total, 0);
  assert.throws(() => svc.listHanoiWards({ q: 'x'.repeat(101) }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => svc.listHanoiWards({ type: 'quận' }), { code: 'VALIDATION_ERROR' });
});

test('Chuẩn hóa địa chỉ: ghép phường/xã + Thành phố Hà Nội, chặn ngoài vùng', () => {
  assert.deepEqual(
    normalizeServiceAddress({ address_text: 'Số 12 ngõ 45 Trần Duy Hưng', ward_code: 166 }),
    { address_text: 'Số 12 ngõ 45 Trần Duy Hưng, Phường Cầu Giấy, Thành phố Hà Nội', ward_code: 166 },
  );
  // Khách đã gõ sẵn phường + Hà Nội -> không lặp lại.
  assert.equal(
    normalizeServiceAddress({ address_text: '5 Xuân Thủy, phuong cau giay, Ha Noi', ward_code: 166 }).address_text,
    '5 Xuân Thủy, phuong cau giay, Ha Noi',
  );
  assert.throws(() => normalizeServiceAddress({ address_text: '1 Lê Lợi', ward_code: 999999 }), { code: 'WARD_NOT_IN_SERVICE_AREA' });
  // App cũ chưa gửi ward_code: còn nhận nếu ghi rõ Hà Nội.
  assert.deepEqual(
    normalizeServiceAddress({ address_text: '123 Cầu Giấy, Hà Nội' }),
    { address_text: '123 Cầu Giấy, Hà Nội', ward_code: null },
  );
  assert.throws(() => normalizeServiceAddress({ address_text: '456 Lê Lợi, Quận 1, TP. Hồ Chí Minh' }), { code: 'ADDRESS_OUTSIDE_SERVICE_AREA' });
  assert.equal(findHanoiWard(166).name, 'Phường Cầu Giấy');
  assert.equal(findHanoiWard(79), null, 'mã tỉnh/xã nơi khác không hợp lệ');
});

function fakeAddressRepo() {
  const addresses = new Map();
  let next = 1;
  return {
    addresses,
    async findOrCreateCustomer() { return { customer_id: '1', user_id: '10' }; },
    async findCustomerByUserId() { return { customer_id: '1', user_id: '10' }; },
    async findAddressById(id) { return addresses.get(String(id)) || null; },
    async listAddresses() { return [...addresses.values()]; },
    async createAddress(customerId, data) {
      const rec = { address_id: String(next++), customer_id: String(customerId), ...data };
      addresses.set(rec.address_id, rec);
      return rec;
    },
    async updateAddress(id, _c, fields) { const a = addresses.get(String(id)); Object.assign(a, fields); return a; },
    // Điền SĐT tài khoản từ sổ địa chỉ (customer-requests.service): ở đây không có hồ sơ -> không ghi gì.
    async findProfileContact() { return null; },
    async setProfilePhoneIfEmpty() { return 0; },
    async setCustomerPhoneIfEmpty() { return 0; },
  };
}

async function start(repo) {
  const sessionService = {
    async authenticate(token) {
      if (token === CUSTOMER) return { user_id: '10', username: 'customer01', role: { role_code: 'CUSTOMER' } };
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const customerRequestsService = createCustomerRequestsService({ dispatch: noopDispatch,
    transaction: async (work) => work({}),
    repository: () => repo,
    notifier: noopNotifier,
    billing: () => ({}),
  });
  const server = createApp({ sessionService, customerRequestsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (method, path, body, token = CUSTOMER) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(root + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, headers: r.headers, body: await r.json() };
  };
  return { server, call };
}

test('GET /locations/hanoi/wards công khai (không cần token), cache 1 ngày', async () => {
  const { server, call } = await start(fakeAddressRepo());
  try {
    const res = await call('GET', '/locations/hanoi/wards?q=tu%20liem', undefined, null);
    assert.equal(res.status, 200);
    assert.equal(res.body.code, 'WARDS_RETRIEVED');
    assert.ok(res.body.data.items.some((w) => w.name === 'Phường Từ Liêm'));
    assert.match(res.headers.get('cache-control'), /max-age=86400/);
    assert.equal((await call('GET', '/locations/hanoi/wards?type=quan', undefined, null)).status, 400);
  } finally { server.close(); }
});

test('Sổ địa chỉ: lưu ward_code, trả ward_name; chặn phường ngoài Hà Nội và địa chỉ ngoài vùng', async () => {
  const repo = fakeAddressRepo();
  const { server, call } = await start(repo);
  const base = { contact_name: 'Nguyễn Văn A', contact_phone: '0901234567' };
  try {
    const ok = await call('POST', '/customer/addresses', { ...base, address_text: 'Số 3 Nguyễn Trãi', ward_code: 364 });
    assert.equal(ok.status, 201);
    const addr = ok.body.data.address;
    assert.deepEqual([addr.ward_code, addr.ward_name, addr.address_text],
      [364, 'Phường Khương Đình', 'Số 3 Nguyễn Trãi, Phường Khương Đình, Thành phố Hà Nội']);

    const outside = await call('POST', '/customer/addresses', { ...base, address_text: '456 Lê Lợi, Quận 1, TP.HCM' });
    assert.deepEqual([outside.status, outside.body.code], [400, 'ADDRESS_OUTSIDE_SERVICE_AREA']);
    const badWard = await call('POST', '/customer/addresses', { ...base, address_text: '1 Lê Lợi', ward_code: 26734 });
    assert.deepEqual([badWard.status, badWard.body.code], [400, 'WARD_NOT_IN_SERVICE_AREA']);
    assert.equal((await call('POST', '/customer/addresses', { ...base, address_text: '1 Lê Lợi', ward_code: 'abc' })).status, 400);

    // Sửa số nhà: giữ phường đang lưu.
    const id = addr.address_id;
    const upd = await call('PATCH', `/customer/addresses/${id}`, { address_text: 'Số 9 Nguyễn Trãi' });
    assert.equal(upd.body.data.address.address_text, 'Số 9 Nguyễn Trãi, Phường Khương Đình, Thành phố Hà Nội');
    // Đổi phường phải gửi kèm số nhà + đường.
    assert.equal((await call('PATCH', `/customer/addresses/${id}`, { ward_code: 166 })).status, 400);
    const moved = await call('PATCH', `/customer/addresses/${id}`, { ward_code: 166, address_text: '5 Xuân Thủy' });
    assert.deepEqual([moved.body.data.address.ward_name, moved.body.data.address.address_text],
      ['Phường Cầu Giấy', '5 Xuân Thủy, Phường Cầu Giấy, Thành phố Hà Nội']);
    // Sửa tên/SĐT không đụng tới địa chỉ.
    assert.equal((await call('PATCH', `/customer/addresses/${id}`, { contact_name: 'Nguyễn Văn B' })).status, 200);
    assert.equal(repo.addresses.get(String(id)).ward_code, 166);
  } finally { server.close(); }
});
