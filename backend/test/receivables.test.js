// Công nợ phải thu (SUC-099→103): danh sách đơn còn nợ, quá hạn, nhật ký nhắc nợ, hạn trả mặc định.
// Số tiền còn nợ do billing tính (AIAS mức 1) -> ở đây dùng billing giả trả số cố định.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createReceivablesRoutes } from '../src/modules/receivables/receivables.routes.js';
import { createReceivablesService } from '../src/modules/receivables/receivables.service.js';
import { defaultDueDate, RECEIVABLE_DUE_DAYS } from '../src/modules/billing/billing.service.js';
import { vnYmd } from '../src/shared/utils/vn-date.js';
import { errorHandler } from '../src/shared/middlewares/error-handler.js';
import { AppError } from '../src/shared/utils/app-error.js';

const ACCOUNTS = {
  STAFF: { user_id: 3, username: 'staff01', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.read.all'] },
  MANAGER: { user_id: 2, username: 'manager01', role: { role_code: 'MANAGER' }, permissions: ['request.manage'] },
  TECH: { user_id: 40, username: 'tech01', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned'] },
};
const sessionService = {
  async authenticate(token) {
    const s = ACCOUNTS[token];
    if (!s) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in.');
    return s;
  },
};

const TODAY = '2026-11-22';
// request_id -> [amount_due, paid]
const AMOUNTS = { 1: [300000, 100000], 2: [500000, 0], 3: [200000, 200000], 4: [150000, 0] };

function fakeRepo() {
  const req = (request_id, request_status, payment_due_date, extra = {}) => ({
    request_id, request_code: `REQ-${request_id}`, request_type: 'STANDARD', request_status, customer_id: request_id + 100,
    contact_name_snapshot: `Khách ${request_id}`, contact_phone_snapshot: `09000000${request_id}`, payment_due_date,
    updated_at: new Date('2026-11-20T00:00:00Z'), customer: { customer_id: request_id + 100, customer_name: `KH ${request_id}`, user_id: request_id + 10 },
    ...extra,
  });
  const state = {
    requests: [
      req(1, 'PARTIALLY_PAID_RECEIVABLE', '2026-11-19'), // quá hạn 3 ngày
      req(2, 'PENDING_PAYMENT', '2026-11-25'),           // chưa tới hạn
      req(3, 'PENDING_PAYMENT', '2026-11-01'),           // đã trả đủ -> không phải công nợ
      req(4, 'PENDING_PAYMENT', null),                   // chưa có hạn -> không quá hạn
      req(5, 'COMPLETED', null),
    ],
    followUps: [{ follow_up_id: 1, request_id: 1, recorded_by: 3, follow_up_at: new Date('2026-11-20T03:00:00Z'),
      collection_outcome: 'Đã gọi, khách hẹn trả', payment_commitment: null, promised_payment_date: '2026-11-24', notes: null }],
  };
  const find = (id) => state.requests.find((r) => String(r.request_id) === String(id)) ?? null;
  return {
    state,
    async listRequests({ statuses, search }) {
      return state.requests.filter((r) => statuses.includes(r.request_status)
        && (!search || [r.request_code, r.contact_name_snapshot, r.contact_phone_snapshot].some((v) => v.includes(search))));
    },
    async findRequest(id) { return find(id); },
    async latestFollowUps(ids) { return state.followUps.filter((f) => ids.map(String).includes(String(f.request_id))); },
    async listFollowUps(id) { return state.followUps.filter((f) => String(f.request_id) === String(id)); },
    async userNames(ids) { return ids.map((user_id) => ({ user_id, full_name: `NV ${user_id}` })); },
    async insertFollowUp(f) { const row = { follow_up_id: state.followUps.length + 1, ...f }; state.followUps.unshift(row); return row; },
    async updateRequest(id, f) { Object.assign(find(id), f); },
  };
}

const amountsOf = (id) => {
  const [amount_due, paid] = AMOUNTS[id] ?? [0, 0];
  return { amount_due, paid, remaining: Math.max(0, amount_due - paid) };
};
const batchCalls = [];
const fakeBilling = () => ({
  async outstanding(id) { return amountsOf(id); },
  async outstandingMany(ids) { batchCalls.push(ids.length); return new Map(ids.map((id) => [String(id), amountsOf(id)])); },
});

async function start(repo) {
  const service = createReceivablesService({ transaction: (w) => w({}), repository: () => repo, billing: fakeBilling, today: () => TODAY });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/office/receivables', createReceivablesRoutes(service, sessionService));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}/api/v1/office/receivables`;
  const call = async (token, method, path, body) => {
    const res = await fetch(`${root}${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  return { server, call };
}

test('Danh sách công nợ: chỉ đơn còn nợ, quá hạn lên đầu, có số tiền và lần nhắc nợ gần nhất', async () => {
  const { server, call } = await start(fakeRepo());
  try {
    const res = await call('STAFF', 'GET', '/');
    assert.equal(res.status, 200);
    assert.equal(batchCalls.at(-1), 4, 'số tiền cả danh sách tính một lượt');
    const { items, summary, pagination } = res.body.data;
    assert.deepEqual(items.map((i) => i.request_id), [1, 2, 4], 'đơn đã trả đủ / COMPLETED không có trong danh sách');
    assert.deepEqual(pagination, { page: 1, limit: 20, total: 3, totalPages: 1 });
    assert.equal(summary.overdue_count, 1);
    const first = items[0];
    assert.equal(first.remaining_amount, 200000);
    assert.equal(first.paid_amount, 100000);
    assert.equal(first.is_overdue, true);
    assert.equal(first.overdue_days, 3);
    assert.equal(first.customer_user_id, 11);
    assert.equal(first.last_follow_up.promised_payment_date, '2026-11-24');
    assert.equal(items[2].payment_due_date, null);
    assert.equal(items[2].is_overdue, false, 'chưa có hạn trả thì không quá hạn');
  } finally { server.close(); }
});

test('Lọc công nợ: quá hạn / chưa quá hạn, trạng thái, tìm kiếm; tham số lạ bị chặn', async () => {
  const { server, call } = await start(fakeRepo());
  try {
    assert.deepEqual((await call('STAFF', 'GET', '/?overdue=true')).body.data.items.map((i) => i.request_id), [1]);
    assert.deepEqual((await call('STAFF', 'GET', '/?overdue=false')).body.data.items.map((i) => i.request_id), [2, 4]);
    assert.deepEqual((await call('STAFF', 'GET', '/?status=PENDING_PAYMENT')).body.data.items.map((i) => i.request_id), [2, 4]);
    assert.deepEqual((await call('STAFF', 'GET', '/?search=REQ-2')).body.data.items.map((i) => i.request_id), [2]);
    assert.equal((await call('STAFF', 'GET', '/?status=COMPLETED')).status, 400);
    assert.equal((await call('STAFF', 'GET', '/?foo=1')).status, 400);
  } finally { server.close(); }
});

test('Quyền: xem cần request.read.all hoặc request.manage; ghi nhắc nợ cần request.manage', async () => {
  const { server, call } = await start(fakeRepo());
  try {
    assert.equal((await call(null, 'GET', '/')).status, 401);
    assert.equal((await call('TECH', 'GET', '/')).status, 403);
    assert.equal((await call('TECH', 'POST', '/1/follow-ups', { collection_outcome: 'x' })).status, 403);
    assert.equal((await call('MANAGER', 'GET', '/')).status, 200);
    assert.equal((await call('STAFF', 'POST', '/1/follow-ups', { collection_outcome: 'x' })).status, 403, 'chỉ có quyền xem: không ghi nhắc nợ');
  } finally { server.close(); }
});

test('Chi tiết công nợ: số tiền, hạn trả và lịch sử nhắc nợ kèm tên người ghi', async () => {
  const { server, call } = await start(fakeRepo());
  try {
    const res = await call('STAFF', 'GET', '/1');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.remaining_amount, 200000);
    assert.equal(res.body.data.last_follow_up, undefined);
    assert.equal(res.body.data.follow_ups.length, 1);
    assert.equal(res.body.data.follow_ups[0].recorded_by_name, 'NV 3');
    assert.equal((await call('STAFF', 'GET', '/99')).status, 404);
    for (const bad of ['/abc', '/0', '/07', '/1e2']) assert.equal((await call('STAFF', 'GET', bad)).status, 400, bad);
  } finally { server.close(); }
});

test('Ghi nhắc nợ: lưu nhật ký, sửa hạn trả kèm theo; đơn hết nợ -> 409; body sai -> 400', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    const res = await call('MANAGER', 'POST', '/1/follow-ups', {
      collection_outcome: 'Khách hẹn trả cuối tuần', promised_payment_date: '2026-11-29', payment_due_date: '2026-11-30',
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.code, 'RECEIVABLE_FOLLOW_UP_RECORDED');
    assert.deepEqual(res.body.data, { follow_up_id: 2, request_id: 1, payment_due_date: '2026-11-30', is_overdue: false, overdue_days: 0 });
    assert.equal(repo.state.requests[0].payment_due_date, '2026-11-30');
    assert.equal(repo.state.followUps[0].recorded_by, 2, 'người ghi lấy từ token');
    assert.equal(repo.state.followUps[0].promised_payment_date, '2026-11-29');

    // Không gửi hạn mới -> giữ hạn cũ.
    const keep = await call('MANAGER', 'POST', '/2/follow-ups', { collection_outcome: 'Không nghe máy' });
    assert.equal(keep.body.data.payment_due_date, '2026-11-25');

    assert.equal((await call('MANAGER', 'POST', '/3/follow-ups', { collection_outcome: 'x' })).body.code, 'NOT_RECEIVABLE');
    assert.equal((await call('MANAGER', 'POST', '/5/follow-ups', { collection_outcome: 'x' })).status, 409);
    assert.equal((await call('MANAGER', 'POST', '/1/follow-ups', {})).status, 400);
    assert.equal((await call('MANAGER', 'POST', '/1/follow-ups', { collection_outcome: 'x', payment_due_date: '2026-02-30' })).status, 400);
    assert.equal((await call('MANAGER', 'POST', '/1/follow-ups', { collection_outcome: 'x', recorded_by: 9 })).status, 400);
  } finally { server.close(); }
});

test('Hạn trả mặc định = ngày Việt Nam + DUE_DAYS', () => {
  // 20:00 UTC ngày 21/11 = 03:00 ngày 22/11 giờ Việt Nam.
  const now = new Date('2026-11-21T20:00:00Z');
  assert.equal(vnYmd(now), '2026-11-22');
  const expected = new Date(Date.UTC(2026, 10, 22 + RECEIVABLE_DUE_DAYS)).toISOString().slice(0, 10);
  assert.equal(defaultDueDate(now), expected);
});
