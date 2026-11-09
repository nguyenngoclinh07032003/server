import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createLoyaltyService } from '../src/modules/loyalty/loyalty.service.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { tierForPoints, nextTierForPoints } from '../src/shared/constants/loyalty.js';

const T = { C1: 'c1'.repeat(32), C2: 'c2'.repeat(32), NEW: 'c3'.repeat(32), TECH: 'b1'.repeat(32) };
const accounts = {
  [T.C1]: { user_id: '10', role: { role_code: 'CUSTOMER' } },
  [T.C2]: { user_id: '20', role: { role_code: 'CUSTOMER' } },
  [T.NEW]: { user_id: '99', role: { role_code: 'CUSTOMER' } }, // chưa có dòng customer
  [T.TECH]: { user_id: '30', role: { role_code: 'TECHNICIAN' } },
};
const sessionService = { async authenticate(t) { if (accounts[t]) return accounts[t]; throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.'); } };
const NOW = new Date('2026-11-10T00:00:00Z');
const DAY = 86400000;

// Mẫu voucher giống seed (20261110), thêm 1 mẫu hết hạn và 1 mẫu tắt.
const VOUCHERS = [
  { voucher_id: '1', voucher_source: 'PUBLIC', voucher_code: 'THO20', label: 'Giảm 20.000đ', discount_amount: '20000.00', min_order_amount: '150000.00', is_active: true },
  { voucher_id: '3', voucher_source: 'REDEEM', code_prefix: 'DIEM20K', label: 'Giảm 20.000đ (đổi điểm)', discount_amount: '20000.00', min_order_amount: '0', point_cost: 100, valid_days: 30, is_active: true },
  { voucher_id: '4', voucher_source: 'REDEEM', code_prefix: 'DIEM50K', label: 'Giảm 50.000đ (đổi điểm)', discount_amount: '50000.00', min_order_amount: '0', point_cost: 250, is_active: true },
  { voucher_id: '6', voucher_source: 'REDEEM', code_prefix: 'CU', label: 'Hết hạn', discount_amount: '1000.00', point_cost: 1, valid_to: new Date(NOW - DAY), is_active: true },
  { voucher_id: '7', voucher_source: 'REDEEM', code_prefix: 'TAT', label: 'Đã tắt', discount_amount: '1000.00', point_cost: 1, is_active: false },
  { voucher_id: '8', voucher_source: 'APOLOGY', code_prefix: 'XINLOI', label: 'Xin lỗi', discount_amount: '30000.00', is_active: true },
];
const active = (v, now) => v.is_active && (!v.valid_from || v.valid_from <= now) && (!v.valid_to || v.valid_to > now);

function fakeRepo() {
  const customers = { 10: { customer_id: '1', points: 120, lifetime_points: 520 }, 20: { customer_id: '2', points: 5000, lifetime_points: 5000 } };
  const state = { wallet: [], txns: [], locked: [] };
  const repo = {
    state, customers,
    async findCustomerByUserId(userId, { forUpdate } = {}) { if (forUpdate) state.locked.push(userId); return customers[userId] ? { ...customers[userId] } : null; },
    async listPointHistory(customerId, { page, limit }) {
      const rows = state.txns.filter((t) => t.customer_id === customerId).reverse();
      return { rows: rows.slice((page - 1) * limit, page * limit), count: rows.length };
    },
    async listActiveVouchers(sources, now) { return VOUCHERS.filter((v) => sources.includes(v.voucher_source) && active(v, now)); },
    async findActiveRedeemTemplate(id, now) { return VOUCHERS.find((v) => v.voucher_id === String(id) && v.voucher_source === 'REDEEM' && active(v, now)) || null; },
    async listWallet(customerId, status) {
      return state.wallet.filter((w) => w.customer_id === customerId && (!status || w.voucher_status === status))
        .map((w) => ({ ...w, voucher: VOUCHERS.find((v) => v.voucher_id === w.voucher_id) }));
    },
    async walletCodeExists(code) { return state.wallet.some((w) => w.voucher_code === code); },
    async insertWalletVoucher(f) { const row = { customer_voucher_id: String(state.wallet.length + 1), issued_at: NOW, ...f }; state.wallet.push(row); return row; },
    // Giống trigger: trừ điểm dùng được, cộng điểm trọn đời khi delta dương.
    async insertPointTransaction(f) {
      const c = Object.values(customers).find((x) => x.customer_id === f.customer_id);
      c.points += f.points_delta; if (f.points_delta > 0) c.lifetime_points += f.points_delta;
      state.txns.push({ point_transaction_id: String(state.txns.length + 1), created_at: NOW, ...f });
    },
  };
  return repo;
}

async function start(repo) {
  const loyaltyService = createLoyaltyService({ transaction: async (w) => w({}), repository: () => repo, notifier: noopNotifier, now: () => NOW });
  const server = createApp({ sessionService, loyaltyService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/customer`;
  const call = async (method, path, body, token = T.C1) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('Hạng thành viên: ngưỡng 0/200/500/1000 điểm trọn đời, hạng kế tiếp', () => {
  assert.equal(tierForPoints(199).tier_code, 'member');
  assert.equal(tierForPoints(200).tier_code, 'silver');
  assert.equal(tierForPoints(520).tier_code, 'gold');
  assert.equal(tierForPoints(5000).tier_code, 'diamond');
  assert.equal(nextTierForPoints(520).tier_code, 'diamond');
  assert.equal(nextTierForPoints(1000), null);
});

test('Điểm thưởng: số dư, hạng, điểm còn thiếu lên hạng; khách mới chưa có dòng customer trả 0 điểm', async () => {
  const { server, call } = await start(fakeRepo());
  try {
    const res = await call('GET', '/loyalty');
    assert.equal(res.status, 200);
    const d = res.body.data;
    assert.deepEqual([d.points, d.lifetime_points, d.tier.tier_code, d.tier.warranty_days], [120, 520, 'gold', 90]);
    assert.deepEqual([d.next_tier.tier_code, d.next_tier.points_needed], ['diamond', 480]);
    assert.deepEqual(d.history, []);

    const fresh = (await call('GET', '/loyalty', undefined, T.NEW)).body.data;
    assert.deepEqual([fresh.points, fresh.tier.tier_code, fresh.next_tier.points_needed], [0, 'member', 200]);
    assert.equal((await call('GET', '/loyalty?limit=999')).status, 400);
  } finally { server.close(); }
});

test('Danh sách ưu đãi: chỉ mã công khai và mẫu đổi điểm còn hiệu lực', async () => {
  const { server, call } = await start(fakeRepo());
  try {
    const d = (await call('GET', '/vouchers/catalog')).body.data;
    assert.deepEqual(d.public_vouchers.map((v) => v.code), ['THO20']);
    assert.deepEqual(d.redeem_options.map((v) => [v.voucher_id, v.point_cost]), [[3, 100], [4, 250]]);
  } finally { server.close(); }
});

test('Đổi điểm: trừ đúng point_cost, phát mã riêng vào ví, ghi sổ điểm; không đủ điểm / mẫu không hợp lệ bị chặn', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    const notEnough = await call('POST', '/vouchers/redeem', { voucher_id: 4 });
    assert.equal(notEnough.status, 409);
    assert.equal(notEnough.body.code, 'INSUFFICIENT_POINTS');
    assert.equal(repo.state.wallet.length, 0);

    for (const bad of ['6', '7', '8', '999']) {
      assert.equal((await call('POST', '/vouchers/redeem', { voucher_id: bad })).body.code, 'VOUCHER_NOT_FOUND', `mẫu ${bad}`);
    }
    assert.equal((await call('POST', '/vouchers/redeem', { voucher_id: 'abc' })).status, 400);
    assert.equal((await call('POST', '/vouchers/redeem', { voucher_id: 3, customer_id: '2' })).status, 400, 'không nhận customer_id từ body');

    const ok = await call('POST', '/vouchers/redeem', { voucher_id: '3' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.points, 20);
    assert.match(ok.body.data.voucher.code, /^DIEM20K[A-Z0-9]{6}$/);
    assert.equal(ok.body.data.voucher.status, 'AVAILABLE');
    assert.equal(ok.body.data.voucher.expires_at, new Date(NOW.getTime() + 30 * DAY).toISOString());
    assert.equal(repo.customers[10].points, 20);
    assert.equal(repo.customers[10].lifetime_points, 520, 'đổi điểm không làm giảm điểm xếp hạng');
    assert.ok(repo.state.locked.includes('10'), 'khóa dòng khách khi đổi điểm');
    const txn = repo.state.txns[0];
    assert.deepEqual([txn.reason_type, txn.points_delta, txn.customer_voucher_id], ['REDEEM', -100, '1']);

    const wallet = (await call('GET', '/vouchers')).body.data.items;
    assert.equal(wallet.length, 1);
    assert.equal(wallet[0].voucher.label, 'Giảm 20.000đ (đổi điểm)');
    const history = (await call('GET', '/loyalty')).body.data.history;
    assert.equal(history[0].points_delta, -100);

    // Ví của khách khác không thấy voucher này.
    assert.equal((await call('GET', '/vouchers', undefined, T.C2)).body.data.items.length, 0);
  } finally { server.close(); }
});

test('Ví voucher: mã quá hạn hiện là EXPIRED, lọc theo trạng thái', async () => {
  const repo = fakeRepo();
  repo.state.wallet.push(
    { customer_voucher_id: '1', customer_id: '1', voucher_id: '3', voucher_code: 'DIEM20KAAAAAA', voucher_status: 'AVAILABLE', issued_at: NOW, expires_at: new Date(NOW - DAY) },
    { customer_voucher_id: '2', customer_id: '1', voucher_id: '4', voucher_code: 'DIEM50KBBBBBB', voucher_status: 'AVAILABLE', issued_at: NOW, expires_at: null },
    { customer_voucher_id: '3', customer_id: '1', voucher_id: '4', voucher_code: 'DIEM50KCCCCCC', voucher_status: 'USED', issued_at: NOW, used_at: NOW },
  );
  const { server, call } = await start(repo);
  try {
    const codes = async (q) => (await call('GET', `/vouchers${q}`)).body.data.items.map((w) => w.code);
    assert.deepEqual(await codes(''), ['DIEM50KBBBBBB']);
    assert.deepEqual(await codes('?status=EXPIRED'), ['DIEM20KAAAAAA']);
    assert.deepEqual(await codes('?status=USED'), ['DIEM50KCCCCCC']);
    assert.equal((await codes('?status=ALL')).length, 3);
    assert.equal((await call('GET', '/vouchers?status=xyz')).status, 400);
  } finally { server.close(); }
});

test('Phân quyền: chỉ khách đã đăng nhập', async () => {
  const { server, call } = await start(fakeRepo());
  try {
    assert.equal((await call('GET', '/loyalty', undefined, T.TECH)).status, 403);
    assert.equal((await call('POST', '/vouchers/redeem', { voucher_id: 3 }, T.TECH)).status, 403);
    assert.equal((await call('GET', '/vouchers', undefined, 'sai')).status, 401);
  } finally { server.close(); }
});
