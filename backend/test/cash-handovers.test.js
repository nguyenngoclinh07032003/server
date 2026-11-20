// Bàn giao tiền mặt thợ thu về văn phòng (RP3 UC-10, mục 9.3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createCashHandoversService } from '../src/modules/cash-handovers/cash-handovers.service.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { AppError } from '../src/shared/utils/app-error.js';

const ACCOUNTS = {
  T1: { user_id: 40, username: 'tech01', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned'] },
  T2: { user_id: 41, username: 'tech02', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned'] },
  STAFF: { user_id: 3, username: 'staff01', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.manage'] },
  CUST: { user_id: 10, username: 'customer01', role: { role_code: 'CUSTOMER' }, permissions: ['request.read.own'] },
};
const sessionService = {
  async authenticate(token) {
    const s = ACCOUNTS[token];
    if (!s) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    return s;
  },
};

function fakeRepo() {
  const pay = (payment_id, extra = {}) => ({ payment_id, request_id: payment_id * 10, amount: '100000', payment_method: 'CASH',
    payment_status: 'CONFIRMED', received_by: 40, paid_at: new Date('2026-11-17T02:00:00Z'), ...extra });
  const state = {
    payments: [pay(1), pay(2, { amount: '250000' }), pay(3, { received_by: 41 }), pay(4, { payment_method: 'BANK_TRANSFER' }),
      pay(5, { payment_status: 'PENDING' })],
    handovers: [], items: [],
  };
  const handoverOf = (id) => state.handovers.find((h) => String(h.handover_id) === String(id)) ?? null;
  const detail = (h) => h && ({
    ...h,
    technician: { user_id: h.technician_id, username: `tech${h.technician_id}`, profile: { full_name: `Thợ ${h.technician_id}` } },
    items: state.items.filter((i) => i.handover_id === h.handover_id)
      .map((i) => ({ payment_id: i.payment_id, payment: { ...state.payments.find((p) => p.payment_id === i.payment_id), request: { request_code: 'REQ' } } })),
  });
  const active = (pid) => state.items.some((i) => i.payment_id === pid && ['SUBMITTED', 'CONFIRMED'].includes(handoverOf(i.handover_id).handover_status));
  return {
    state,
    async listUnhandedCash(tid) {
      return state.payments.filter((p) => p.received_by === tid && p.payment_method === 'CASH' && p.payment_status === 'CONFIRMED' && !active(p.payment_id))
        .map((p) => ({ ...p, request: { request_code: `REQ-${p.request_id}` } }));
    },
    async lockPayments(ids) { return state.payments.filter((p) => ids.includes(String(p.payment_id))); },
    async itemsOfPayments(ids) {
      return state.items.filter((i) => ids.includes(String(i.payment_id))).map((i) => ({ ...i, handover: { handover_status: handoverOf(i.handover_id).handover_status } }));
    },
    async releaseItems(rows) {
      state.items = state.items.filter((i) => !rows.some((r) => r.handover_id === i.handover_id && r.payment_id === i.payment_id));
    },
    async insertHandover(f, ids) {
      const h = { handover_id: state.handovers.length + 1, submitted_at: new Date(), confirmed_at: null, confirmed_by: null, ...f };
      state.handovers.push(h);
      for (const pid of ids) state.items.push({ handover_id: h.handover_id, payment_id: Number(pid) });
      return h;
    },
    async findHandover(id) { return handoverOf(id); },
    async updateHandover(id, f) { Object.assign(handoverOf(id), f); },
    async findHandoverDetail(id) { return detail(handoverOf(id)); },
    async listHandovers({ technicianId, status }) {
      const rows = state.handovers.filter((h) => (!technicianId || String(h.technician_id) === String(technicianId)) && (!status || h.handover_status === status));
      return { rows: rows.map(detail), count: rows.length };
    },
  };
}

async function start(repo) {
  const sent = [];
  const office = [];
  const notifier = () => ({ ...noopNotifier(), async users(ids, n) { sent.push({ ids, type: n.type }); },
    async permission(code, n, opts = {}) { office.push({ code, type: n.type, except: opts.except, body: n.body }); } });
  const cashHandoversService = createCashHandoversService({
    transaction: (w) => w({}), repository: () => repo, notifier, realtime: { toOffice() {} },
  });
  const server = createApp({ sessionService, cashHandoversService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (token, method, path, body) => {
    const r = await fetch(root + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call, sent, office };
}

test('Thợ nộp tiền mặt: chỉ khoản CASH đã xác nhận do chính mình nhận, không nộp trùng; tổng tiền đúng', async () => {
  const repo = fakeRepo();
  const { server, call, office } = await start(repo);
  try {
    assert.equal((await call(null, 'GET', '/technician/handovers/pending')).status, 401);
    assert.equal((await call('CUST', 'GET', '/technician/handovers/pending')).status, 403);
    const pending = await call('T1', 'GET', '/technician/handovers/pending');
    assert.equal(pending.status, 200);
    assert.deepEqual(pending.body.data.items.map((i) => i.payment_id), [1, 2]);
    assert.equal(pending.body.data.total_amount, 350000);

    for (const ids of [[3], [4], [5], [999]]) {
      const r = await call('T1', 'POST', '/technician/handovers', { payment_ids: ids });
      assert.deepEqual([r.status, r.body.code], [409, 'PAYMENT_NOT_HANDOVERABLE'], `khoản ${ids}`);
    }
    assert.equal((await call('T1', 'POST', '/technician/handovers', { payment_ids: [] })).status, 400);
    assert.equal((await call('T1', 'POST', '/technician/handovers', { payment_ids: [1, 1] })).status, 400);
    assert.equal((await call('T1', 'POST', '/technician/handovers', { payment_ids: [1], technician_id: 41 })).status, 400, 'trường lạ');

    const sub = await call('T1', 'POST', '/technician/handovers', { payment_ids: [1, '2'], notes: 'Nộp tiền ngày 17/11' });
    assert.equal(sub.status, 201);
    // Văn phòng (request.manage) nhận thông báo phiếu mới; các lần nộp bị chặn trước đó không gửi gì.
    assert.deepEqual(office.map((o) => [o.code, o.type]), [['request.manage', 'HANDOVER_SUBMITTED']]);
    assert.match(office[0].body, /350\.000đ/);
    const h = sub.body.data.handover;
    assert.deepEqual([h.handover_id, h.handover_status, h.total_amount, h.items.length, h.technician.user_id], [1, 'SUBMITTED', 350000, 2, 40]);
    const again = await call('T1', 'POST', '/technician/handovers', { payment_ids: [2] });
    assert.deepEqual([again.status, again.body.code], [409, 'PAYMENT_ALREADY_HANDED_OVER']);
    assert.equal((await call('T1', 'GET', '/technician/handovers/pending')).body.data.items.length, 0);
    assert.equal((await call('T1', 'GET', '/technician/handovers')).body.data.items.length, 1);
    assert.equal((await call('T2', 'GET', '/technician/handovers')).body.data.items.length, 0, 'chỉ thấy của mình');
  } finally { server.close(); }
});

test('Văn phòng xác nhận / từ chối bàn giao; từ chối thì thợ nộp lại được; đã xử lý thì không xử lý lại', async () => {
  const repo = fakeRepo();
  const { server, call, sent } = await start(repo);
  try {
    await call('T1', 'POST', '/technician/handovers', { payment_ids: [1] });
    await call('T1', 'POST', '/technician/handovers', { payment_ids: [2] });
    assert.equal((await call('T1', 'GET', '/office/handovers')).status, 403);
    const list = await call('STAFF', 'GET', '/office/handovers?status=SUBMITTED&technician_id=40');
    assert.equal(list.body.data.items.length, 2);
    assert.equal((await call('STAFF', 'GET', '/office/handovers?status=BOGUS')).status, 400);
    assert.equal((await call('STAFF', 'GET', '/office/handovers/1')).body.data.handover.total_amount, 100000);
    assert.equal((await call('STAFF', 'GET', '/office/handovers/99')).status, 404);

    const ok = await call('STAFF', 'POST', '/office/handovers/1/confirm', { note: 'Đã đếm đủ' });
    assert.equal(ok.status, 200);
    assert.deepEqual([ok.body.data.handover.handover_status, ok.body.data.handover.confirmed_by], ['CONFIRMED', 3]);
    const twice = await call('STAFF', 'POST', '/office/handovers/1/reject', { reason: 'Thiếu tiền' });
    assert.deepEqual([twice.status, twice.body.code], [409, 'HANDOVER_NOT_PENDING']);

    assert.equal((await call('STAFF', 'POST', '/office/handovers/2/reject', { reason: 'abc' })).status, 400, 'lý do quá ngắn');
    const rej = await call('STAFF', 'POST', '/office/handovers/2/reject', { reason: 'Thiếu 50.000đ' });
    assert.equal(rej.body.data.handover.handover_status, 'REJECTED');
    assert.match(rej.body.data.handover.notes, /Văn phòng từ chối: Thiếu 50.000đ/);
    assert.deepEqual(sent.map((s) => [s.ids[0], s.type]), [[40, 'HANDOVER_CONFIRMED'], [40, 'HANDOVER_REJECTED']]);

    // Khoản của đợt bị từ chối quay lại danh sách chờ nộp và nộp lại được trong đợt mới.
    assert.deepEqual((await call('T1', 'GET', '/technician/handovers/pending')).body.data.items.map((i) => i.payment_id), [2]);
    const resub = await call('T1', 'POST', '/technician/handovers', { payment_ids: [2] });
    assert.equal(resub.status, 201);
    assert.equal(resub.body.data.handover.handover_id, 3);
    assert.equal(repo.state.items.filter((i) => i.payment_id === 2).length, 1, 'khoản chỉ nằm trong 1 đợt');
  } finally { server.close(); }
});
