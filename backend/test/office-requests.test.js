// Văn phòng: tìm / xem mọi đơn, đặt hộ khách gọi hotline, hủy đơn, tạo đơn khắc phục trong 3 ngày (cử lại thợ cũ).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createOfficeRequestsService } from '../src/modules/office-requests/office-requests.service.js';
import { createRequestLifecycleOps } from '../src/modules/office-requests/request-lifecycle.js';
import { AppError } from '../src/shared/utils/app-error.js';

const ACCOUNTS = {
  STAFF: { user_id: 3, username: 'staff01', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.manage', 'request.read.all'] },
  MANAGE_ONLY: { user_id: 4, username: 'staff02', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.manage'] },
  READ_ONLY: { user_id: 5, username: 'staff03', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.read.all'] },
  CUST: { user_id: 10, username: 'customer01', role: { role_code: 'CUSTOMER' }, permissions: ['request.read.own'] },
};
const sessionService = {
  async authenticate(token) {
    if (!ACCOUNTS[token]) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    return ACCOUNTS[token];
  },
};
const DAY = 86_400_000;
const future = (hours) => new Date(Date.now() + hours * 3600e3).toISOString();

function fixture() {
  const state = {
    requests: [
      { request_id: 1, request_code: 'REQ-1', customer_id: 1, request_type: 'STANDARD', request_status: 'RECEIVED', estimated_total: '300000.00' },
      { request_id: 2, request_code: 'REQ-2', customer_id: 1, request_type: 'STANDARD', request_status: 'READY_FOR_REPAIR' },
      { request_id: 3, request_code: 'REQ-3', customer_id: 1, request_type: 'STANDARD', request_status: 'COMPLETED' },
      { request_id: 4, request_code: 'BH-4', customer_id: 1, request_type: 'WARRANTY', request_status: 'COMPLETED', original_request_id: 3 },
    ],
    completedAt: { 3: new Date(Date.now() - DAY), 4: new Date(Date.now() - DAY) },
    customers: [{ customer_id: 1, customer_name: 'Khách App', phone: '0912345678', user_id: 10 }],
    cancelled: [], inserted: [], assigned: [], booked: [], sent: [], vouchersReleased: [], listCalls: [], technicianLookups: [],
    openWarranty: null, eligibility: [], latestTechnician: 40,
  };
  const find = (id) => state.requests.find((r) => String(r.request_id) === String(id)) ?? null;
  const officeRepo = {
    async listRequests(args) { state.listCalls.push(args); return { rows: state.requests.slice(0, 2), count: 2 }; },
    // Đơn 1 đang có thợ 40; đơn 2 chưa phân công.
    async latestTechnicians(ids) {
      state.technicianLookups.push(ids.map(String));
      return new Map([['1', { technician_id: 40, full_name: 'Thợ A', employee_code: 'TECH01', assignment_status: 'ACTIVE' }]]);
    },
    async findRequest(id) { return find(id); },
    async completedAt(id) { return state.completedAt[id] ?? null; },
    async findCustomerById(id) { return state.customers.find((c) => String(c.customer_id) === String(id)) ?? null; },
    async findCustomerByPhone(phones) { return state.customers.find((c) => phones.includes(c.phone)) ?? null; },
    async createCustomer(f) { const c = { customer_id: 50, user_id: null, ...f }; state.customers.push(c); return c; },
    async cancelByStaff(args) { state.cancelled.push(args); find(args.requestId).request_status = 'CANCELLED_BY_STAFF'; },
  };
  const customerRepo = {
    async findRequestById(id) {
      const r = find(id) ?? state.inserted.find((x) => String(x.request_id) === String(id));
      return r ? { service_address_snapshot: '1 Phố Huế', contact_name_snapshot: 'Khách App', contact_phone_snapshot: '0912345678',
        items: [{ service_id: 122, service_name_snapshot: 'Sửa chữa tivi', quantity: 1, selected_price: '300000' }], ...r } : null;
    },
    async findOpenWarrantyOf() { return state.openWarranty; },
    async insertServiceRequest({ request, items, history }) {
      const row = { request_id: 100 + state.inserted.length, ...request, items, history };
      state.inserted.push(row);
      return row.request_id;
    },
    async findLatestTechnicianId() { return state.latestTechnician; },
  };
  const notifier = () => ({
    async users(ids, n) { state.sent.push(['users', ids.filter(Boolean).join(','), n.type]); },
    async requestCustomer(id, n) { state.sent.push(['customer', String(id), n.type]); },
    async requestTechnicians(id, n) { state.sent.push(['technicians', String(id), n.type]); },
  });
  const service = createOfficeRequestsService({
    transaction: (work) => work({}),
    repository: () => officeRepo,
    customerRepository: () => customerRepo,
    paymentSummaries: async () => new Map([['1', { amount_due: 550000, paid_amount: 0, remaining_amount: 550000 }]]),
    booking: { async book(client, args) {
      state.booked.push(args);
      return { request: { request_id: 77, request_code: 'REQ-77' }, pricing_pending: false, dispatch: { auto_assigned: true, opened_to_market: false } };
    } },
    lifecycle: (client) => createRequestLifecycleOps(client, {
      repository: () => officeRepo, notifier,
      billing: () => ({ async releaseWalletVoucher(id) { state.vouchersReleased.push(id); return true; } }),
    }),
    dispatch: () => ({
      async eligibility(requestId, technicianId, options) { state.eligibilityOptions = options; return state.eligibility; },
      async assign(request, technicianId, { staffId }) { state.assigned.push([request.request_code, technicianId, staffId]); return 900; },
      async refillMissing(request) { state.refilled = [...(state.refilled ?? []), request.request_code]; return []; },
    }),
    notifier,
  });
  return { state, service };
}

async function start(service) {
  const server = createApp({ sessionService, officeRequestsService: service }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/office/requests`;
  const call = async (token, method, path, body) => {
    const r = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('Văn phòng: danh sách mọi đơn lọc theo nhóm trạng thái / tìm kiếm; chi tiết; chặn chưa đăng nhập và sai quyền', async () => {
  const { state, service } = fixture();
  const { server, call } = await start(service);
  try {
    assert.equal((await call(null, 'GET', '/all')).status, 401);
    assert.equal((await call('CUST', 'GET', '/all')).status, 403);
    // Bảng nhóm chốt 18/11: request.read.all (Staff) hoặc request.manage (Manager) đều xem + thao tác văn phòng được.
    for (const who of ['MANAGE_ONLY', 'READ_ONLY']) {
      assert.equal((await call(who, 'GET', '/all')).status, 200, who);
      assert.equal((await call(who, 'GET', '/1')).status, 200, who);
    }
    state.listCalls.length = 0; state.technicianLookups.length = 0;
    const list = await call('STAFF', 'GET', '/all?status=AWAITING_PAYMENT&search=REQ-1&page=2&limit=10');
    assert.equal(list.status, 200);
    // Mỗi dòng có thợ của đơn (1 query cho cả trang); chưa phân công -> null.
    assert.deepEqual(state.technicianLookups[0], ['1', '2']);
    assert.deepEqual(list.body.data.items[0].technician, { technician_id: 40, full_name: 'Thợ A', employee_code: 'TECH01', assignment_status: 'ACTIVE' });
    assert.equal(list.body.data.items[1].technician, null);
    assert.equal(list.body.data.items[0].estimated_total, 300000);
    assert.equal(list.body.data.items[0].amount_due, 550000);
    assert.equal(list.body.data.items[0].payment_summary.amount_due, 550000);
    assert.equal(list.body.data.items[1].amount_due, null);
    assert.deepEqual(state.listCalls[0], { statuses: ['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW'],
      search: 'REQ-1', requestType: undefined, source: undefined, customerId: undefined, customerUserId: undefined,
      sort: 'created_at', order: 'desc', limit: 10, offset: 10 });
    await call('STAFF', 'GET', '/all?status=COMPLETED&source=HOTLINE');
    assert.deepEqual([state.listCalls[1].statuses, state.listCalls[1].source], [['COMPLETED'], 'HOTLINE']);
    assert.equal((await call('STAFF', 'GET', '/all?status=BOGUS')).status, 400);
    // Sắp xếp (SUC-025): chỉ nhận cột trong whitelist.
    await call('STAFF', 'GET', '/all?sort=preferred_time&order=asc');
    assert.deepEqual([state.listCalls.at(-1).sort, state.listCalls.at(-1).order], ['preferred_time', 'asc']);
    assert.equal((await call('STAFF', 'GET', '/all?sort=contact_phone_snapshot')).status, 400);
    assert.equal((await call('STAFF', 'GET', '/all?order=up')).status, 400);
    // Lịch sử dịch vụ của một khách (SUC-104).
    assert.equal((await call('STAFF', 'GET', '/all?customer_id=1')).status, 200);
    assert.equal(state.listCalls.at(-1).customerId, '1');
    assert.equal((await call('STAFF', 'GET', '/all?customer_id=abc')).status, 400);
    assert.equal((await call('STAFF', 'GET', '/all?customer_id=0')).status, 400);
    // Từ trang Khách hàng: lọc theo mã tài khoản của khách.
    assert.equal((await call('STAFF', 'GET', '/all?customer_user_id=92')).status, 200);
    assert.equal(state.listCalls.at(-1).customerUserId, '92');
    assert.equal((await call('STAFF', 'GET', '/all?customer_user_id=x')).status, 400);

    assert.equal((await call('STAFF', 'GET', '/1')).body.data.request.request_code, 'REQ-1');
    assert.equal((await call('STAFF', 'GET', '/999')).status, 404);
  } finally { server.close(); }
});

test('Văn phòng đặt hộ hotline: tìm khách theo SĐT, chưa có thì tạo hồ sơ khách không tài khoản; dùng chung luật đặt đơn', async () => {
  const { state, service } = fixture();
  const { server, call } = await start(service);
  const body = (extra) => ({ new_address: { address_text: '25 Phố Huế, Hai Bà Trưng', contact_name: 'Bà Lan', contact_phone: '0987654321' },
    preferred_time: future(48), items: [{ service_id: 122 }], ...extra });
  try {
    // Khách đã có tài khoản app (SĐT dạng +84 vẫn khớp).
    const existing = await call('STAFF', 'POST', '/', body({ customer: { name: 'Khách App', phone: '+84912345678' } }));
    assert.equal(existing.status, 201);
    assert.deepEqual(existing.body.data.customer, { customer_id: 1, customer_name: 'Khách App', has_account: true, created: false });
    assert.deepEqual([state.booked[0].source, state.booked[0].actorId], ['HOTLINE', 3]);
    assert.deepEqual(state.sent.at(-1), ['users', '10', 'REQUEST_CREATED_BY_STAFF'], 'khách có app nhận thông báo');

    // Khách mới gọi lần đầu -> tạo hồ sơ khách (không tài khoản).
    const created = await call('STAFF', 'POST', '/', body({ customer: { name: 'Bà Lan', phone: '0987654321' } }));
    assert.equal(created.body.data.customer.created, true);
    assert.equal(state.customers.at(-1).phone, '0987654321');
    assert.equal(state.customers.at(-1).user_id, null);

    assert.equal((await call('STAFF', 'POST', '/', body({ customer_id: 999 }))).body.code, 'CUSTOMER_NOT_FOUND');
    assert.equal((await call('STAFF', 'POST', '/', body({}))).status, 400, 'thiếu thông tin khách');
    assert.equal((await call('STAFF', 'POST', '/', body({ customer_id: 1, request_status: 'COMPLETED' }))).status, 400, 'trường lạ');
  } finally { server.close(); }
});

test('Văn phòng hủy đơn: chưa bắt đầu sửa thì hủy được (báo thợ, trả voucher, báo khách); đang sửa / đã xong thì 409', async () => {
  const { state, service } = fixture();
  const { server, call } = await start(service);
  try {
    assert.equal((await call('STAFF', 'POST', '/1/cancel', { reason: 'ok' })).status, 400, 'lý do quá ngắn');
    const ok = await call('STAFF', 'POST', '/1/cancel', { reason: 'Khách gọi hotline báo bận' });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.data, { request_id: 1, request_status: 'CANCELLED_BY_STAFF', voucher_returned: true });
    assert.deepEqual(state.cancelled[0], { requestId: 1, from: 'RECEIVED', changedBy: 3, reason: 'Khách gọi hotline báo bận' });
    assert.deepEqual(state.sent.map((s) => s[2]), ['REQUEST_CANCELLED', 'REQUEST_CANCELLED_BY_STAFF'], 'báo thợ trước khi đóng phân công');
    assert.equal((await call('STAFF', 'POST', '/2/cancel', { reason: 'Khách đổi ý giữa chừng' })).body.code, 'CANNOT_CANCEL');
    assert.equal((await call('STAFF', 'POST', '/3/cancel', { reason: 'Khách đổi ý giữa chừng' })).body.code, 'CANNOT_CANCEL');
  } finally { server.close(); }
});

test('Đơn khắc phục trong 3 ngày: tạo đơn WARRANTY nguồn REWORK miễn phí, cử lại thợ cũ nếu rảnh; bận thì để văn phòng chọn thợ', async () => {
  const { state, service } = fixture();
  const { server, call } = await start(service);
  const body = { preferred_time: future(30), note: 'Tivi lại mất hình sau 1 ngày' };
  try {
    const ok = await call('STAFF', 'POST', '/3/rework', body);
    assert.equal(ok.status, 201);
    const row = state.inserted[0];
    assert.deepEqual([row.request_type, row.request_source, row.original_request_id, row.request_status, row.created_by],
      ['WARRANTY', 'REWORK', 3, 'RECEIVED', 3]);
    assert.ok(row.request_code.startsWith('KP-'));
    assert.equal(row.items[0].selected_price, 0, 'khắc phục miễn phí');
    assert.deepEqual(ok.body.data.original_technician, { technician_id: 40, assigned: true, reasons: [] });
    assert.deepEqual(state.assigned[0].slice(1), [40, 3]);
    // Thợ chính cũ được xét cả khi chỉ phủ một phần danh mục; phần còn lại tự ghép thợ phụ.
    assert.equal(state.eligibilityOptions.partial, true);
    assert.equal(state.refilled.length, 1);

    // Thợ cũ trùng lịch -> không gán, văn phòng chọn thợ khác.
    state.eligibility = ['TIME_CONFLICT'];
    const busy = await call('STAFF', 'POST', '/3/rework', body);
    assert.deepEqual(busy.body.data.original_technician, { technician_id: 40, assigned: false, reasons: ['TIME_CONFLICT'] });
    assert.equal(state.assigned.length, 1);
    assert.equal(state.refilled.length, 1, 'không cử được thợ chính thì không ghép thợ phụ');

    state.openWarranty = { request_id: 101, request_code: 'KP-1' };
    assert.equal((await call('STAFF', 'POST', '/3/rework', body)).body.code, 'WARRANTY_ALREADY_OPEN');
    state.openWarranty = null;
    state.completedAt[3] = new Date(Date.now() - 4 * DAY);
    assert.equal((await call('STAFF', 'POST', '/3/rework', body)).body.code, 'REWORK_WINDOW_EXPIRED');
    assert.equal((await call('STAFF', 'POST', '/1/rework', body)).body.code, 'NOT_COMPLETED');
    assert.equal((await call('STAFF', 'POST', '/4/rework', body)).body.code, 'NOT_REWORKABLE');
    assert.equal((await call('STAFF', 'POST', '/3/rework', { preferred_time: future(30), note: 'x' })).status, 400);
  } finally { server.close(); }
});

test('Id không có giá trị trả null, không phải 0: đơn thường không có đơn gốc; không tìm được thợ cũ khi tạo đơn khắc phục', async () => {
  const { state, service } = fixture();
  state.requests[0].original_request_id = null; // DB trả NULL cho đơn thường
  const { server, call } = await start(service);
  try {
    const list = await call('STAFF', 'GET', '/all');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.items.map((i) => i.original_request_id), [null, null], 'web hiện "Đơn gốc: #0" nếu trả 0');

    state.latestTechnician = null;
    const rework = await call('STAFF', 'POST', '/3/rework', { preferred_time: future(30), note: 'Tivi lại mất hình sau 1 ngày' });
    assert.equal(rework.status, 201);
    assert.deepEqual(rework.body.data.original_technician, { technician_id: null, assigned: false, reasons: ['NOT_AVAILABLE'] });
  } finally { server.close(); }
});
