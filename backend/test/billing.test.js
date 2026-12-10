// Hóa đơn & thanh toán của khách, hoàn thành đơn (điểm, bảo hành), thu tiền mặt của thợ.
// Công thức tiền là AIAS mức 1 (nhóm tự viết): ở đây dùng BỘ CÔNG THỨC GIẢ trả số cố định
// chỉ để kiểm tra luồng API (ai được gọi, ghi gì vào DB), không kiểm tra cách tính tiền.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createBillingService, createBillingOps } from '../src/modules/billing/billing.service.js';
import { notImplemented } from '../src/shared/pricing/formulas.js';

// Bộ công thức "chưa viết": kiểm tra cơ chế dự phòng khi một công thức còn thiếu (501, bỏ qua cộng điểm...).
const pendingFormulas = Object.fromEntries(['orderGoods', 'comboDiscount', 'voucherDiscount', 'tierPartDiscount',
  'lateDiscount', 'amountDue', 'pointsForCompletedOrder'].map((n) => [n, () => notImplemented(n)]));
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { signPayosData } from '../src/modules/billing/payos-client.js';
import { defaultDueDate } from '../src/modules/billing/billing.service.js';

const CHECKSUM = 'test-payos-checksum-0123456789abcdef';

// payOS giả: trả dữ liệu link giống API thật (payos.vn/docs/api), ghi lại link đã tạo / đã hủy, không gọi mạng.
function fakePayos() {
  const created = [];
  const cancelled = [];
  return {
    configured: true, created, cancelled,
    async createPaymentLink(p) {
      created.push(p);
      return { bin: '970422', accountNumber: 'V3CAS0123456789', accountName: 'HRMSS DEMO', amount: p.amount,
        description: p.description, orderCode: p.orderCode, currency: 'VND', paymentLinkId: `pl-${p.orderCode}`,
        status: 'PENDING', checkoutUrl: `https://pay.payos.vn/web/pl-${p.orderCode}`, qrCode: `000201-${p.orderCode}-${p.amount}` };
    },
    async cancelPaymentLink(id, reason) { cancelled.push([String(id), reason]); return { status: 'CANCELLED' }; },
  };
}

const ACCOUNTS = {
  C1: { user_id: 10, username: 'customer01', role: { role_code: 'CUSTOMER' }, permissions: ['request.read.own', 'request.create.own'] },
  C2: { user_id: 11, username: 'customer02', role: { role_code: 'CUSTOMER' }, permissions: ['request.read.own', 'request.create.own'] },
  T1: { user_id: 40, username: 'tech01', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned'] },
  S1: { user_id: 3, username: 'staff01', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.manage'] },
};
const sessionService = {
  async authenticate(token) {
    const s = ACCOUNTS[token];
    if (!s) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    return s;
  },
};

// Bộ công thức giả: amount_due = 300.000đ cố định, điểm = 30 (đơn bảo hành 0đ / 0 điểm).
const fakeFormulas = {
  tierPartDiscount: () => 0,
  lateDiscount: () => 0,
  amountDue: (i) => (i.request_type === 'WARRANTY' ? 0 : 300000),
  pointsForCompletedOrder: (i) => (i.request_type === 'WARRANTY' ? 0 : 30),
};

function fakeRepo() {
  const state = {
    customers: [{ customer_id: 1, user_id: 10 }, { customer_id: 2, user_id: 11 }],
    requests: [
      { request_id: 5, request_code: 'REQ-5', customer_id: 1, request_type: 'STANDARD', request_status: 'COMPLETED',
        preferred_payment_method: 'CASH', goods_amount: '300000', product_discount_amount: '0', combo_discount_amount: '0',
        voucher_discount_amount: '0', tier_part_discount_percent: '0', late_compensation_percent: '0', warranty_days: 60 },
      { request_id: 6, request_code: 'REQ-6', customer_id: 1, request_type: 'STANDARD', request_status: 'RECEIVED',
        preferred_payment_method: 'CASH', customer_voucher_id: 9 },
      { request_id: 7, request_code: 'BH-7', customer_id: 1, request_type: 'WARRANTY', request_status: 'COMPLETED', warranty_days: null },
    ],
    payments: [], online: [], points: [], history: [],
    wallet: [
      { customer_voucher_id: 9, customer_id: 1, voucher_id: 3, voucher_code: 'DIEM20KAAA111', voucher_status: 'USED', used_request_id: 6, used_at: new Date() },
      { customer_voucher_id: 10, customer_id: 1, voucher_id: 3, voucher_code: 'DIEM20KBBB222', voucher_status: 'AVAILABLE', expires_at: new Date('2099-01-01') },
      { customer_voucher_id: 11, customer_id: 2, voucher_id: 3, voucher_code: 'DIEM20KCCC333', voucher_status: 'AVAILABLE' },
      { customer_voucher_id: 12, customer_id: 1, voucher_id: 3, voucher_code: 'DIEM20KDDD444', voucher_status: 'AVAILABLE', expires_at: new Date('2020-01-01') },
    ],
    templates: [
      { voucher_id: 1, voucher_source: 'PUBLIC', voucher_code: 'THO20', is_active: true, discount_amount: '20000', min_order_amount: '150000' },
      { voucher_id: 3, voucher_source: 'REDEEM', voucher_code: null, code_prefix: 'DIEM20K', is_active: true, discount_amount: '20000', min_order_amount: '0' },
    ],
  };
  let nextPayment = 1;
  return {
    state,
    async findRequest(id) { return state.requests.find((r) => String(r.request_id) === String(id)) ?? null; },
    async findAssignmentRequest(id) {
      const jobs = { 500: { assignment_id: 500, technician_id: 40, assignment_status: 'ENDED', request_id: 5 },
        501: { assignment_id: 501, technician_id: 41, assignment_status: 'ACTIVE', request_id: 5 },
        502: { assignment_id: 502, technician_id: 40, assignment_status: 'CANCELLED', request_id: 5 } };
      return jobs[id] ?? null;
    },
    async findCustomerByUser(uid) { return state.customers.find((c) => String(c.user_id) === String(uid)) ?? null; },
    async listApprovedQuotations() { return []; },
    async findRequests(ids) { return state.requests.filter((r) => ids.includes(String(r.request_id))); },
    async listApprovedQuotationsFor() { return []; },
    async listConfirmedPaymentsFor(ids) { return state.payments.filter((p) => ids.includes(String(p.request_id)) && p.payment_status === 'CONFIRMED'); },
    async updateRequest(id, f) { Object.assign(state.requests.find((r) => String(r.request_id) === String(id)), f); },
    async changeStatus({ requestId, from, to, changedBy, reason }) {
      state.requests.find((r) => String(r.request_id) === String(requestId)).request_status = to;
      state.history.push({ requestId, from, to, changedBy, reason });
    },
    async listPayments(id) { return state.payments.filter((p) => String(p.request_id) === String(id)); },
    async findPaymentById(id) { return state.payments.find((p) => Number(p.payment_id) === Number(id)) ?? null; },
    async findPaymentByReference(ref) { return state.payments.find((p) => p.transaction_reference === ref) ?? null; },
    async insertPayment(f) { const p = { payment_id: nextPayment++, created_at: new Date(), ...f }; state.payments.push(p); return p; },
    async updatePayment(id, f) { Object.assign(state.payments.find((p) => p.payment_id === id), f); },
    async findOnlineTxnByPayment(pid) { return state.online.find((t) => t.payment_id === pid) ?? null; },
    async insertOnlineTxn(f) { const t = { online_transaction_id: state.online.length + 1, ...f }; state.online.push(t); return t; },
    async updateOnlineTxn(id, f) { Object.assign(state.online.find((t) => t.online_transaction_id === id), f); },
    async hasPointTransaction(rid, reason) { return state.points.some((p) => p.request_id === rid && p.reason_type === reason); },
    async insertPointTransaction(f) { state.points.push(f); },
    async findWalletVoucher(id) { return state.wallet.find((w) => w.customer_voucher_id === id) ?? null; },
    async updateWalletVoucher(id, f) { Object.assign(state.wallet.find((w) => w.customer_voucher_id === id), f); },
    async findWalletVoucherByCode(code) { return state.wallet.find((w) => w.voucher_code === code) ?? null; },
    async findVoucherTemplate(where) {
      return state.templates.find((t) => Object.entries(where).every(([k, v]) => t[k] === v)) ?? null;
    },
  };
}

async function start(repo, opts = {}) {
  const payos = opts.payos ?? fakePayos();
  const billingService = createBillingService({
    transaction: (w) => w({}), repository: () => repo, notifier: noopNotifier, formulas: fakeFormulas,
    payos, payosChecksumKey: CHECKSUM,
    payosOptions: { returnUrl: 'https://hrmss.test/ok', cancelUrl: 'https://hrmss.test/cancel', linkTtlMinutes: 0, descriptionPrefix: 'HR' },
    ...opts,
  });
  const server = createApp({ sessionService, billingService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}/api/v1`;
  const base = `${root}/customer/requests`;
  const call = async (token, method, path, body) => {
    const url = (path.startsWith('/technician') || path.startsWith('/office') ? root : base) + path;
    const r = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  // Gửi webhook giống payOS: {code, desc, success, data, signature = HMAC-SHA256(checksum key, data đã sắp key)}.
  const postWebhook = async (body) => {
    const r = await fetch(`${root}/payments/payos/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const webhook = (data, { key = CHECKSUM, tamper = false, code = '00' } = {}) => {
    const signature = signPayosData(data, key);
    const sent = tamper ? { ...data, amount: Number(data.amount) + 999 } : data;
    return postWebhook({ code, desc: code === '00' ? 'success' : 'failed', success: code === '00', data: sent, signature });
  };
  return { server, call, webhook, postWebhook, payos };
}

test('Hóa đơn: khách xem được đơn của mình, không xem đơn người khác; chưa có công thức -> 501', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    const bill = await call('C1', 'GET', '/5/bill');
    assert.equal(bill.status, 200);
    assert.equal(bill.body.data.bill.amount_due, 300000);
    assert.equal(bill.body.data.payment_status, 'UNPAID');
    assert.equal((await call('C2', 'GET', '/5/bill')).status, 404, 'chống IDOR');
    assert.equal((await call('T1', 'GET', '/5/bill')).status, 403);
    assert.equal((await call('C1', 'GET', '/abc/bill')).status, 400);
  } finally { server.close(); }

  const real = await start(fakeRepo(), { formulas: pendingFormulas });
  try {
    const r = await real.call('C1', 'GET', '/5/bill');
    assert.equal(r.status, 501);
    assert.equal(r.body.code, 'FORMULA_NOT_IMPLEMENTED');
  } finally { real.server.close(); }
});

// Giao dịch mẫu đúng định dạng webhook payOS (payos.vn/docs/du-lieu-tra-ve/webhook).
const tx = (reference, extra = {}) => ({ orderCode: 1, amount: 300000, description: 'HR1', accountNumber: 'V3CAS0123456789',
  reference, transactionDateTime: '2026-11-19 10:00:00', currency: 'VND', paymentLinkId: 'pl-1', code: '00', desc: 'Thành công',
  counterAccountBankId: '', counterAccountBankName: 'MB Bank', counterAccountName: null, counterAccountNumber: null,
  virtualAccountName: '', virtualAccountNumber: '', ...extra });

test('VietQR + payOS: link thanh toán payOS, khách không tự xác nhận chuyển khoản, webhook có chữ ký mới ghi nhận tiền', async () => {
  const repo = fakeRepo();
  const { server, call, webhook, postWebhook, payos } = await start(repo);
  try {
    assert.equal((await call('C1', 'POST', '/6/payments/vietqr')).status, 409, 'đơn chưa đến bước thanh toán');
    const qr = await call('C1', 'POST', '/5/payments/vietqr');
    assert.equal(qr.status, 201);
    const d = qr.body.data;
    assert.deepEqual([d.provider, d.amount, d.transfer_content, d.bank_bin, d.account_no], ['PAYOS', 300000, 'HR1', '970422', 'V3CAS0123456789']);
    assert.equal(d.bank_name, 'MB Bank', 'app hiện tên ngân hàng ở màn QR (BIN 970422)');
    // App chỉ nhận ảnh từ img.vietqr.io: dựng từ đúng tài khoản + nội dung payOS cấp.
    assert.match(d.qr_image_url, /^https:\/\/img\.vietqr\.io\/image\/970422-V3CAS0123456789-compact2\.png\?amount=300000&addInfo=HR1/);
    assert.deepEqual([d.checkout_url, d.qr_code, d.expires_at], ['https://pay.payos.vn/web/pl-1', '000201-1-300000', null]);
    // Gửi payOS: orderCode = payment_id, đúng số tiền, nội dung ngắn (<= 9 ký tự), URL quay về.
    assert.deepEqual(payos.created, [{ orderCode: 1, amount: 300000, description: 'HR1',
      returnUrl: 'https://hrmss.test/ok', cancelUrl: 'https://hrmss.test/cancel', expiredAt: null }]);
    assert.deepEqual([repo.state.online[0].provider, repo.state.online[0].provider_transaction_reference], ['PAYOS', '1']);
    assert.equal((await call('C1', 'POST', '/5/payments/vietqr')).body.data.payment_id, d.payment_id, 'không tạo trùng');
    assert.equal(payos.created.length, 1, 'mở lại màn QR dùng lại link cũ');

    const self = await call('C1', 'POST', '/5/payments/confirm', { method: 'BANK_TRANSFER' });
    assert.equal(self.status, 409, 'khách không tự xác nhận chuyển khoản');
    assert.equal(self.body.code, 'BANK_TRANSFER_AUTO_CONFIRMED');

    // Chữ ký sai khóa / data bị sửa sau khi ký / thiếu chữ ký -> 401, không ghi gì.
    assert.equal((await webhook(tx('FT1'), { key: 'sai-khoa' })).status, 401);
    assert.equal((await webhook(tx('FT1'), { tamper: true })).status, 401, 'data bị sửa');
    assert.equal((await postWebhook({ code: '00', desc: 'success', data: tx('FT1') })).status, 401, 'thiếu chữ ký');
    assert.equal(repo.state.payments[0].payment_status, 'PENDING');

    // Không được tính tiền nhưng vẫn trả 200 success để payOS không gửi lại.
    const cases = [
      [tx('FT2', { code: '01', desc: 'Thất bại' }), 'IGNORED_NOT_SUCCESS'],
      [tx('FT3', { orderCode: 77 }), 'UNKNOWN_PAYMENT'],
      // Webhook thử payOS gửi lúc đăng ký URL (orderCode mẫu 123).
      [tx('FT4', { orderCode: 123, paymentLinkId: 'abc-test', description: 'VQRIO123', amount: 3000 }), 'UNKNOWN_PAYMENT'],
      // Đúng orderCode nhưng không phải link hệ thống đã tạo.
      [tx('FT5', { paymentLinkId: 'pl-khac' }), 'UNKNOWN_PAYMENT'],
    ];
    for (const [payload, expected] of cases) {
      const r = await webhook(payload);
      assert.equal(r.status, 200);
      assert.deepEqual([r.body.success, r.body.result], [true, expected]);
    }
    assert.equal(repo.state.payments[0].payment_status, 'PENDING', 'chưa ghi nhận tiền');

    const ok = await webhook(tx('FT7'));
    assert.deepEqual([ok.status, ok.body.result, ok.body.payment_id], [200, 'CONFIRMED', 1]);
    assert.equal(repo.state.payments[0].payment_status, 'CONFIRMED');
    assert.equal(repo.state.payments[0].transaction_reference, 'PAYOS-FT7');
    assert.equal(repo.state.online[0].transaction_status, 'SUCCESS');
    assert.equal((await webhook(tx('FT7'))).body.result, 'DUPLICATE', 'payOS gửi lại');
    // Chuyển thêm vào link đã trả xong: tiền thật đã về -> ghi vào đơn thành tiền dư (văn phòng hoàn), không bỏ qua.
    const again = await webhook(tx('FT8'));
    assert.equal(again.body.result, 'ALREADY_PAID_CREDITED');
    assert.equal(repo.state.payments.find((p) => p.transaction_reference === 'PAYOS-FT8')?.payment_status, 'CONFIRMED');
    const billAfter = (await call('C1', 'GET', '/5/bill')).body.data;
    assert.deepEqual([billAfter.payment_status, billAfter.overpaid_amount], ['PAID', 300000]);
    assert.equal((await webhook(tx('FT8'))).body.result, 'DUPLICATE', 'payOS gửi lại không ghi 2 lần');
    assert.equal((await call('C1', 'POST', '/5/payments/confirm', { method: 'CARD' })).status, 400);
  } finally { server.close(); }
});

test('payOS chuyển thiếu -> ghi khoản đã nhận riêng, GIỮ link cũ cho phần còn lại; chuyển dư -> ghi dư để văn phòng hoàn', async () => {
  const repo = fakeRepo();
  const { server, call, webhook, payos } = await start(repo);
  try {
    await call('C1', 'POST', '/5/payments/vietqr');
    const partial = await webhook(tx('P1', { amount: 200000 }));
    assert.deepEqual([partial.body.result, partial.body.received_amount, partial.body.requested_amount], ['PARTIAL', 200000, 300000]);
    const got = repo.state.payments.find((p) => p.transaction_reference === 'PAYOS-P1');
    assert.deepEqual([got.amount, got.payment_status], [200000, 'CONFIRMED'], 'ghi đúng số thực nhận, dòng riêng');
    assert.deepEqual([repo.state.payments[0].amount, repo.state.payments[0].payment_status], [100000, 'PENDING'], 'link cũ còn chờ phần thiếu');
    assert.match(got.notes, /payOS · ref P1 · MB Bank · chuyển thiếu/);
    let bill = (await call('C1', 'GET', '/5/bill')).body.data;
    assert.deepEqual([bill.payment_status, bill.paid_amount, bill.remaining_amount], ['PARTIALLY_PAID', 200000, 100000]);

    // payOS nhận nhiều lần chuyển cho một link (trạng thái UNDERPAID): giữ link, ảnh QR ghi đúng số còn thiếu.
    const qr2 = await call('C1', 'POST', '/5/payments/vietqr');
    assert.equal(qr2.status, 201);
    assert.deepEqual([qr2.body.data.amount, qr2.body.data.transfer_content, qr2.body.data.qr_code], [100000, 'HR1', null], 'cùng link, đúng số còn thiếu');
    assert.match(qr2.body.data.qr_image_url, /amount=100000&addInfo=HR1/);
    assert.equal(payos.created.length, 1, 'không tạo link mới cho phần còn thiếu');
    const rest = await webhook(tx('P2', { amount: 100000 }));
    assert.equal(rest.body.result, 'CONFIRMED');
    bill = (await call('C1', 'GET', '/5/bill')).body.data;
    assert.deepEqual([bill.payment_status, bill.paid_amount, bill.remaining_amount, bill.overpaid_amount], ['PAID', 300000, 0, 0]);
  } finally { server.close(); }

  const repo2 = fakeRepo();
  const s2 = await start(repo2);
  try {
    await s2.call('C1', 'POST', '/5/payments/vietqr');
    const over = await s2.webhook(tx('O1', { amount: 350000 }));
    assert.equal(over.body.result, 'OVERPAID');
    assert.match(repo2.state.payments[0].notes, /chuyển dư/);
    const bill = (await s2.call('C1', 'GET', '/5/bill')).body.data;
    assert.deepEqual([bill.payment_status, bill.overpaid_amount], ['PAID', 50000]);
    assert.equal((await s2.webhook(tx('O2', { amount: 0 }))).body.result, 'IGNORED_ZERO_AMOUNT');
  } finally { s2.server.close(); }
});

test('payOS: người khác chuyển 1.000đ vào link của khách KHÔNG làm mất khoản thanh toán thật của khách', async () => {
  const repo = fakeRepo();
  const { server, call, webhook } = await start(repo);
  try {
    await call('C1', 'POST', '/5/payments/vietqr');
    // Người khác chuyển 1.000đ vào tài khoản + nội dung của link.
    assert.equal((await webhook(tx('S1', { amount: 1000 }))).body.result, 'PARTIAL');
    // Khách thật vẫn quét QR cũ và chuyển đủ 300.000đ.
    const real = await webhook(tx('S2', { amount: 300000 }));
    assert.equal(real.body.result, 'OVERPAID', 'tiền của khách được ghi nhận (dư 1.000đ để hoàn)');
    const bill = (await call('C1', 'GET', '/5/bill')).body.data;
    assert.deepEqual([bill.payment_status, bill.paid_amount, bill.overpaid_amount], ['PAID', 301000, 1000]);

    // Link cũ đã bị thay (FAILED) mà tiền vẫn về: ghi vào đơn, không bỏ qua.
    const repo2 = fakeRepo();
    const s2 = await start(repo2);
    try {
      await s2.call('C1', 'POST', '/5/payments/vietqr');
      repo2.state.payments[0].payment_status = 'FAILED';
      const stale = await s2.webhook(tx('S3', { amount: 300000 }));
      assert.equal(stale.body.result, 'STALE_CODE_CREDITED');
      assert.equal((await s2.call('C1', 'GET', '/5/bill')).body.data.paid_amount, 300000);
    } finally { s2.server.close(); }
  } finally { server.close(); }
});

test('payOS: nội dung chuyển khoản phải đúng description đã lưu; khách sửa nội dung -> không tự xác nhận, giữ vết để văn phòng đối soát', async () => {
  const repo = fakeRepo();
  const { server, call, webhook } = await start(repo);
  try {
    await call('C1', 'POST', '/5/payments/vietqr');
    assert.equal(repo.state.online[0].provider_payload.description, 'HR1', 'nội dung payOS cấp được lưu trong DB');

    // Khách sửa nội dung khi quét -> không ghi nhận tự động, đơn vẫn chờ thanh toán.
    const edited = await webhook(tx('M1', { description: 'tra tien sua may lanh' }));
    assert.deepEqual([edited.status, edited.body.result, edited.body.received_amount], [200, 'DESCRIPTION_MISMATCH', 300000]);
    assert.equal(repo.state.payments[0].payment_status, 'PENDING', 'khoản chờ giữ nguyên');
    const held = repo.state.payments.find((p) => p.transaction_reference === 'PAYOS-M1');
    assert.deepEqual([held.payment_status, held.amount], ['FAILED', 300000], 'lưu vết tiền đã về, không tính là đã trả');
    assert.match(held.notes, /TIỀN ĐÃ VỀ nhưng nội dung CK "tra tien sua may lanh" khác "HR1"/);
    let bill = (await call('C1', 'GET', '/5/bill')).body.data;
    assert.deepEqual([bill.payment_status, bill.paid_amount], ['PENDING', 0]);
    assert.equal((await webhook(tx('M1', { description: 'tra tien sua may lanh' }))).body.result, 'DUPLICATE', 'gửi lại không ghi 2 lần');

    // "HR12" là nội dung của đơn khác, không được coi là "HR1".
    assert.equal((await webhook(tx('M2', { description: 'HR12' }))).body.result, 'DESCRIPTION_MISMATCH');

    // Ngân hàng tự thêm chữ trước / sau, khác hoa thường -> vẫn đúng nội dung đã cấp.
    const ok = await webhook(tx('M3', { description: 'MBVCB.123456.hr1.CT tu 0123456789 NGUYEN VAN A' }));
    assert.equal(ok.body.result, 'CONFIRMED');
    bill = (await call('C1', 'GET', '/5/bill')).body.data;
    assert.deepEqual([bill.payment_status, bill.paid_amount], ['PAID', 300000], 'chỉ cộng khoản đúng nội dung');
  } finally { server.close(); }
});

test('payOS: đổi số tiền / mã cũ thời SePay / link hết hạn -> hủy link cũ trên payOS, tạo link mới đúng số tiền', async () => {
  const repo = fakeRepo();
  const { server, call, payos } = await start(repo, { now: () => new Date('2026-11-19T03:00:00Z'),
    payosOptions: { returnUrl: 'https://hrmss.test/ok', cancelUrl: 'https://hrmss.test/cancel', linkTtlMinutes: 30, descriptionPrefix: 'HR' } });
  try {
    const first = (await call('C1', 'POST', '/5/payments/vietqr')).body.data;
    const exp = Math.floor(new Date('2026-11-19T03:00:00Z').getTime() / 1000) + 1800;
    assert.equal(payos.created[0].expiredAt, exp, 'gửi hạn link cho payOS');
    assert.equal(first.expires_at, '2026-11-19T03:30:00.000Z');

    // Số tiền khoản chờ khác số còn phải trả (vd. duyệt thêm báo giá) -> hủy link 1, tạo link 2.
    repo.state.payments[0].amount = 250000;
    const second = (await call('C1', 'POST', '/5/payments/vietqr')).body.data;
    assert.deepEqual([second.payment_id, second.amount, second.transfer_content], [2, 300000, 'HR2']);
    assert.deepEqual(payos.cancelled, [['1', 'Huỷ: số tiền cần trả đã thay đổi']]);
    assert.equal(repo.state.payments[0].payment_status, 'FAILED');

    // Link đã hết hạn -> tạo lại.
    repo.state.online[1].provider_payload.expiredAt = exp - 7200;
    const third = (await call('C1', 'POST', '/5/payments/vietqr')).body.data;
    assert.equal(third.payment_id, 3);
    assert.deepEqual(payos.cancelled.at(-1), ['2', 'Huỷ: tạo lại link payOS']);
  } finally { server.close(); }

  // Khoản chờ tạo từ thời SePay (provider VIETQR, không có link payOS) -> bỏ, tạo link payOS mới.
  const repo2 = fakeRepo();
  repo2.state.payments.push({ payment_id: 50, request_id: 5, amount: 300000, payment_method: 'BANK_TRANSFER', payment_channel: 'ONLINE',
    payment_status: 'PENDING', created_at: new Date() });
  repo2.state.online.push({ online_transaction_id: 1, payment_id: 50, request_id: 5, provider: 'VIETQR',
    provider_transaction_reference: 'HRMSS50', requested_amount: 300000, transaction_status: 'INITIATED' });
  const s2 = await start(repo2);
  try {
    const qr = (await s2.call('C1', 'POST', '/5/payments/vietqr')).body.data;
    assert.equal(qr.provider, 'PAYOS');
    assert.equal(repo2.state.payments.find((p) => p.payment_id === 50).payment_status, 'FAILED');
    assert.equal(s2.payos.cancelled.length, 0, 'mã SePay không có link payOS để hủy');
  } finally { s2.server.close(); }
});

test('payOS chưa cấu hình khóa -> 503; văn phòng xác nhận tay khi webhook lỗi; khách/thợ không dùng được API văn phòng', async () => {
  const repo = fakeRepo();
  const noKey = await start(repo, { payosChecksumKey: '' });
  try {
    assert.equal((await noKey.webhook(tx('K1'))).status, 503);
  } finally { noKey.server.close(); }

  const repo2 = fakeRepo();
  const { server, call } = await start(repo2);
  try {
    await call('C1', 'POST', '/5/payments/vietqr');
    assert.equal((await call('C1', 'POST', '/office/requests/5/payments/confirm', { method: 'BANK_TRANSFER' })).status, 403);
    assert.equal((await call('T1', 'POST', '/office/requests/5/payments/confirm', { method: 'BANK_TRANSFER' })).status, 403);
    const office = await call('S1', 'POST', '/office/requests/5/payments/confirm', { method: 'BANK_TRANSFER', note: 'Khách ghi sai nội dung, đã đối soát sao kê' });
    assert.equal(office.status, 200);
    assert.equal(office.body.data.payment_status, 'PAID');
    assert.equal(repo2.state.payments[0].received_by, 3);
    assert.equal((await call('S1', 'POST', '/office/requests/5/payments/confirm', { method: 'CASH' })).status, 409, 'đã trả đủ');
    assert.equal((await call('S1', 'POST', '/office/requests/999/payments/confirm', { method: 'CASH' })).status, 404);
  } finally { server.close(); }
});

test('Văn phòng xem hóa đơn + lịch sử thanh toán của mọi đơn (SUC-097), có người nhận tiền / mã giao dịch; khách và thợ bị chặn', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    await call('C1', 'POST', '/5/payments/vietqr');
    await call('S1', 'POST', '/office/requests/5/payments/confirm', { method: 'BANK_TRANSFER', note: 'Đã đối soát sao kê' });
    const r = await call('S1', 'GET', '/office/requests/5/bill');
    assert.equal(r.status, 200);
    assert.equal(r.body.code, 'BILL_RETRIEVED');
    assert.equal(r.body.data.bill.amount_due, 300000);
    assert.equal(r.body.data.payment_status, 'PAID');
    assert.equal(r.body.data.payments.length, 1);
    const p = r.body.data.payments[0];
    assert.deepEqual([p.payment_id, p.status, p.amount, p.received_by], [1, 'CONFIRMED', 300000, 3]);
    assert.ok('transaction_reference' in p && 'notes' in p && 'recorded_by' in p);
    assert.equal((await call('C1', 'GET', '/office/requests/5/bill')).status, 403);
    assert.equal((await call('T1', 'GET', '/office/requests/5/bill')).status, 403);
    assert.equal((await call('S1', 'GET', '/office/requests/999/bill')).status, 404);
    assert.equal((await call('S1', 'GET', '/office/requests/abc/bill')).status, 400);
  } finally { server.close(); }
});

test('Thanh toán tiền mặt: khách chỉ BÁO đã trả (chờ xác nhận), thợ xác nhận mới tính là đã trả; chưa cấu hình payOS -> 503; đơn bảo hành không phải trả', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo, { payos: { configured: false } });
  try {
    const noPayos = await call('C1', 'POST', '/5/payments/vietqr');
    assert.deepEqual([noPayos.status, noPayos.body.code], [503, 'PAYOS_NOT_CONFIGURED']);
    const cash = await call('C1', 'POST', '/5/payments/confirm', { method: 'CASH' });
    assert.equal(cash.status, 200);
    assert.equal(repo.state.payments[0].payment_channel, 'DIRECT');
    // Khách tự bấm không làm đơn thành "đã trả": chỉ là khoản chờ xác nhận.
    assert.equal(repo.state.payments[0].payment_status, 'PENDING');
    assert.equal(cash.body.data.payment_status, 'PENDING');
    assert.equal(cash.body.data.paid_amount, 0);
    assert.equal(cash.body.data.cash_claim_pending, true);
    // Bấm lại không tạo khoản thứ 2.
    await call('C1', 'POST', '/5/payments/confirm', { method: 'CASH' });
    assert.equal(repo.state.payments.length, 1);
    // Thợ của việc khác / việc đã bị huỷ không xác nhận được.
    assert.equal((await call('T1', 'POST', '/technician/jobs/501/payments/confirm-cash')).status, 404);
    assert.equal((await call('T1', 'POST', '/technician/jobs/502/payments/confirm-cash')).status, 404);
    assert.equal((await call('C1', 'POST', '/technician/jobs/500/payments/confirm-cash')).status, 403);
    // Thợ của việc xác nhận đã nhận -> xác nhận ĐÚNG khoản đang chờ (không ghi trùng), hoá đơn thành PAID.
    const tech = await call('T1', 'POST', '/technician/jobs/500/payments/confirm-cash');
    assert.equal(tech.status, 200);
    assert.equal(tech.body.data.cash_collected, 300000);
    assert.equal(tech.body.data.payment_status, 'PAID');
    assert.equal(repo.state.payments.length, 1);
    assert.equal(repo.state.payments[0].payment_status, 'CONFIRMED');
    assert.equal(repo.state.payments[0].received_by, 40);
    assert.equal((await call('T1', 'POST', '/technician/jobs/500/payments/confirm-cash')).body.code, 'ALREADY_PAID');
    const warranty = await call('C1', 'GET', '/7/bill');
    assert.equal(warranty.body.data.payment_status, 'NOTHING_TO_PAY');
    assert.equal((await call('C1', 'POST', '/7/payments/confirm', { method: 'CASH' })).status, 409);
  } finally { server.close(); }
});

test('Hoàn thành đơn: chốt số tiền cuối của hóa đơn (amount_due) vào final_bill_amount, gọi lại thì ghi đè', async () => {
  const repo = fakeRepo();
  const ops = createBillingOps(repo, { formulas: fakeFormulas, inspectionFee: 0 });
  const bill = await ops.bill(repo.state.requests[0]);
  await ops.onCompleted(5, 40);
  assert.equal(repo.state.requests[0].final_bill_amount, bill.amount_due);
  // Lần gọi sau (đơn đã cộng điểm) vẫn ghi lại số tiền lúc đó.
  repo.state.requests[0].final_bill_amount = -1;
  await ops.onCompleted(5, 40);
  assert.equal(repo.state.requests[0].final_bill_amount, bill.amount_due);
});

test('Hoàn thành đơn: không tự ghi bảo hành (chờ biên bản PASSED), cộng điểm 1 lần; chưa có công thức vẫn hoàn thành', async () => {
  const repo = fakeRepo();
  const ops = createBillingOps(repo, { formulas: fakeFormulas, inspectionFee: 0 });
  const done = await ops.onCompleted(5, 40);
  assert.deepEqual(done, { warranty_start_date: null, warranty_end_date: null, points_awarded: 30, points_pending_formula: false });
  assert.equal(repo.state.requests[0].warranty_start_date ?? null, null, 'không ghi ngày bảo hành');
  assert.equal(repo.state.points.length, 1);
  assert.equal(repo.state.points[0].reason_type, 'ORDER_COMPLETED');
  assert.equal((await ops.onCompleted(5, 40)).points_awarded, 0, 'không cộng lần 2');
  assert.equal(repo.state.points.length, 1);

  const repo2 = fakeRepo();
  const pending = await createBillingOps(repo2, { formulas: pendingFormulas }).onCompleted(5, 40);
  assert.equal(pending.points_awarded, null);
  assert.equal(pending.points_pending_formula, true);
  // Đã có biên bản PASSED: trả lại đúng ngày bảo hành trong đơn.
  Object.assign(repo2.state.requests[0], { warranty_start_date: '2026-11-09', warranty_end_date: '2027-01-08' });
  assert.equal((await createBillingOps(repo2, { formulas: pendingFormulas }).onCompleted(5, 40)).warranty_end_date, '2027-01-08');
  assert.equal(repo2.state.points.length, 0);
});

test('Thợ thu tiền mặt khi hoàn thành; khách đã chọn VietQR thì từ chối; trả voucher về ví khi hủy đơn', async () => {
  const repo = fakeRepo();
  const ops = createBillingOps(repo, { formulas: fakeFormulas });
  assert.deepEqual(await ops.recordCashByTechnician(5, 40), { amount: 300000 });
  assert.equal(repo.state.payments[0].received_by, 40);
  assert.deepEqual(await ops.recordCashByTechnician(5, 40), { amount: 0 }, 'đã thu đủ');
  repo.state.requests[0].preferred_payment_method = 'BANK_TRANSFER';
  await assert.rejects(() => ops.recordCashByTechnician(5, 40), (e) => e.code === 'CUSTOMER_PAYS_BY_QR');

  assert.equal(await ops.releaseWalletVoucher(6), true);
  assert.equal(repo.state.wallet[0].voucher_status, 'AVAILABLE');
  assert.equal(await ops.releaseWalletVoucher(6), false, 'không trả 2 lần');
});

test('Voucher lúc đặt đơn: mã ví của chính khách / mã công khai; mã người khác, hết hạn, chưa đủ điều kiện bị chặn', async () => {
  const bookingFormulas = {
    ...fakeFormulas,
    orderGoods: (lines) => ({ goods_amount: lines.reduce((a, l) => a + l.price * l.qty, 0), product_discount_amount: 0 }),
    comboDiscount: () => ({ amount: 0, label: null }),
    voucherDiscount: (v, subtotal) => (subtotal >= Number(v.min_order_amount) ? Number(v.discount_amount) : 0),
    amountDue: (i) => i.booked_amount - i.voucher_discount,
  };
  const repo = fakeRepo();
  const ops = createBillingOps(repo, { formulas: bookingFormulas });
  const lines = [{ price: 180000, qty: 1 }];

  const wallet = await ops.bookingPricing(lines, 'diem20kbbb222', 1);
  assert.equal(wallet.voucher.wallet.customer_voucher_id, 10);
  assert.equal(wallet.amounts.voucher_discount_amount, 20000);
  assert.equal(wallet.amounts.estimated_total, 160000);
  await ops.consumeWalletVoucher(wallet.voucher.wallet, 99);
  assert.equal(repo.state.wallet[1].voucher_status, 'USED');
  assert.equal(repo.state.wallet[1].used_request_id, 99);

  const pub = await ops.bookingPricing(lines, 'THO20', 1);
  assert.equal(pub.voucher.wallet, null);
  assert.equal(pub.amounts.voucher_discount_amount, 20000);

  const code = (p) => p.then(() => 'OK', (e) => e.code);
  assert.equal(await code(ops.bookingPricing(lines, 'DIEM20KCCC333', 1)), 'VOUCHER_NOT_FOUND', 'mã của khách khác');
  assert.equal(await code(ops.bookingPricing(lines, 'DIEM20KDDD444', 1)), 'VOUCHER_EXPIRED');
  assert.equal(await code(ops.bookingPricing(lines, 'DIEM20KBBB222', 1)), 'VOUCHER_NOT_AVAILABLE', 'đã dùng');
  assert.equal(await code(ops.bookingPricing([{ price: 100000, qty: 1 }], 'THO20', 1)), 'VOUCHER_NOT_APPLICABLE');
  assert.equal(await code(ops.bookingPricing(lines, 'KHONGCO', 1)), 'VOUCHER_NOT_FOUND');

  // Chưa có công thức: không voucher -> vẫn đặt được (pricing_pending); có voucher -> 501.
  const pending = createBillingOps(fakeRepo(), { formulas: pendingFormulas });
  assert.deepEqual(await pending.bookingPricing(lines, null, 1), { amounts: null, voucher: null, pricing_pending: true });
  assert.equal(await code(pending.bookingPricing(lines, 'THO20', 1)), 'FORMULA_NOT_IMPLEMENTED');
});

test('Hóa đơn của thợ: chỉ việc của mình (kể cả đã xong), biết số tiền mặt cần thu; khách chọn VietQR thì không thu', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    const own = await call('T1', 'GET', '/technician/jobs/500/bill');
    assert.equal(own.status, 200);
    assert.equal(own.body.data.assignment_id, 500);
    assert.equal(own.body.data.cash_to_collect, 300000);
    assert.equal('payments' in own.body.data, false, 'không lộ giao dịch của khách');
    assert.equal((await call('T1', 'GET', '/technician/jobs/501/bill')).status, 404, 'việc của thợ khác');
    assert.equal((await call('T1', 'GET', '/technician/jobs/502/bill')).status, 404, 'phân công đã hủy');
    assert.equal((await call('C1', 'GET', '/technician/jobs/500/bill')).status, 403);
    repo.state.requests[0].preferred_payment_method = 'BANK_TRANSFER';
    assert.equal((await call('T1', 'GET', '/technician/jobs/500/bill')).body.data.cash_to_collect, 0);
  } finally { server.close(); }
});

test('Hóa đơn của thợ: khối hoa hồng (15% vật tư kho) chỉ có khi đơn COMPLETED; chưa có công thức -> amount null', async () => {
  // Chưa viết công thức (AIAS Mức 1): vẫn trả tỷ lệ, amount = null.
  const repo = fakeRepo();
  let s = await start(repo, { formulas: { ...fakeFormulas, technicianCommission: () => notImplemented('technicianCommission') } });
  try {
    const c = (await s.call('T1', 'GET', '/technician/jobs/500/bill')).body.data.commission;
    assert.deepEqual(c, { labor_share_percent: 70, material_commission_percent: 15, amount: null, formula_ready: false });
    repo.state.requests[0].request_status = 'READY_FOR_ACCEPTANCE'; // đã trả đủ, chờ nghiệm thu: app hiện "Hoàn thành"
    assert.equal((await s.call('T1', 'GET', '/technician/jobs/500/bill')).body.data.commission.material_commission_percent, 15);
    repo.state.requests[0].request_status = 'PENDING_PAYMENT';
    assert.equal((await s.call('T1', 'GET', '/technician/jobs/500/bill')).body.data.commission, null, 'chưa hoàn thành');
  } finally { s.server.close(); }

  // Công thức giả (không kiểm tra cách tính): nhận đủ đầu vào, số tiền được làm tròn và trả về app.
  const seen = [];
  const repo2 = fakeRepo();
  repo2.listApprovedQuotations = async () => [{ quotation_status: 'APPROVED', items: [
    { item_type: 'MATERIAL', unit_price: '200000', quantity: '1', is_external_purchase: false },
    { item_type: 'LABOR', unit_price: '100000', quantity: '1', is_external_purchase: false },
  ] }];
  repo2.countVisitTechnicians = async () => 2;
  s = await start(repo2, { formulas: { ...fakeFormulas, technicianCommission: (i) => { seen.push(i); return 30000.4; } } });
  try {
    const c = (await s.call('T1', 'GET', '/technician/jobs/500/bill')).body.data.commission;
    assert.equal(c.amount, 30000);
    assert.equal(c.formula_ready, true);
    assert.equal(seen[0].material_commission_percent, 15);
    assert.equal(seen[0].team_size, 2);
    assert.deepEqual(seen[0].items[0], { item_type: 'MATERIAL', unit_price: 200000, quantity: 1, is_external_purchase: false });
  } finally { s.server.close(); }
});

test('Đơn hủy: chỉ thu phí kiểm tra khi khách từ chối báo giá lúc thợ đã đến (SUPPLEMENTAL REJECTED)', async () => {
  const opsFor = (onSiteRejected) => createBillingOps({
    async listApprovedQuotations() { return []; },
    async hasRejectedOnSiteQuotation() { return onSiteRejected; },
  }, { inspectionFee: 100000 });
  const cancelled = { request_id: 9, request_status: 'CANCELLED_BY_CUSTOMER', request_type: 'STANDARD', goods_amount: '300000' };
  // Khách tự hủy (> 1 giờ trước giờ hẹn) hoặc từ chối báo giá trước khi thợ đi: không mất gì.
  assert.equal((await opsFor(false).bill(cancelled)).amount_due, 0);
  // Từ chối báo giá phát sinh tại nhà: phí kiểm tra.
  assert.equal((await opsFor(true).bill(cancelled)).amount_due, 100000);
  // Đơn chưa hủy không hỏi phí kiểm tra.
  const active = createBillingOps({
    async listApprovedQuotations() { return []; },
    async hasRejectedOnSiteQuotation() { throw new Error('không được gọi'); },
  }, { inspectionFee: 100000 });
  assert.equal((await active.bill({ ...cancelled, request_status: 'IN_PROGRESS' })).amount_due, 300000);
});

// Lỗi đã gặp (11/11/2026): văn phòng xác nhận khoản chuyển khoản đang chờ -> 500
// "WHERE parameter request_id has invalid undefined value" vì listPayments không lấy request_id,
// trong khi confirmTransfer dùng payment.request_id. Repository giả ở trên trả đủ cột nên không bắt được.
test('Repository: listPayments lấy cả request_id (confirmTransfer cần để báo khách)', async () => {
  const { createBillingRepository } = await import('../src/modules/billing/billing.repository.js');
  const { getModels } = await import('../src/db/sequelize.models.js');
  const { sequelize } = await import('../src/config/sequelize.js');
  const Payment = getModels(sequelize).payment;
  const original = Payment.findAll;
  let captured = null;
  Payment.findAll = async (opts) => { captured = opts; return []; };
  try {
    await createBillingRepository().listPayments('4');
  } finally {
    Payment.findAll = original;
  }
  assert.ok(captured, 'listPayments phải gọi Payment.findAll');
  assert.ok(captured.attributes.includes('request_id'));
  assert.ok(captured.attributes.includes('payment_status'));
});

test('Sửa xong -> khách kiểm tra máy và thanh toán: chưa trả PENDING_PAYMENT, trả thiếu PARTIALLY_PAID_RECEIVABLE, đủ READY_FOR_ACCEPTANCE', async () => {
  const repo = fakeRepo();
  const ops = createBillingOps(repo, { formulas: fakeFormulas });
  const req = repo.state.requests[0];
  req.request_status = 'PENDING_PAYMENT';
  assert.equal(await ops.settleAfterWork(5, 40), 'PENDING_PAYMENT', 'chưa trả gì: giữ nguyên');
  assert.equal(repo.state.history.length, 0);
  assert.equal(req.payment_due_date, defaultDueDate(), 'bắt đầu còn nợ: ghi hạn trả mặc định');
  req.payment_due_date = '2026-12-31';
  await repo.insertPayment({ request_id: 5, amount: 100000, payment_status: 'CONFIRMED' });
  assert.equal(await ops.settleAfterWork(5, 40), 'PARTIALLY_PAID_RECEIVABLE');
  assert.equal(req.payment_due_date, '2026-12-31', 'không ghi đè hạn văn phòng đã sửa');
  assert.deepEqual(await ops.outstanding(5), { amount_due: 300000, paid: 100000, remaining: 200000 });
  // Bản gom nhiều đơn (danh sách công nợ) cho đúng cùng số tiền với từng đơn.
  const many = await ops.outstandingMany([5, 7]);
  assert.deepEqual(many.get('5'), await ops.outstanding(5));
  assert.deepEqual(many.get('7'), await ops.outstanding(7));
  await repo.insertPayment({ request_id: 5, amount: 200000, payment_status: 'CONFIRMED' });
  assert.equal(await ops.settleAfterWork(5, null), 'READY_FOR_ACCEPTANCE');
  // Trả đủ = app hiển thị "Hoàn thành": cộng điểm hoàn thành 1 lần; bảo hành chờ biên bản nghiệm thu PASSED.
  assert.deepEqual(repo.state.points.map((p) => [p.reason_type, p.points_delta]), [['ORDER_COMPLETED', 30]]);
  assert.equal(req.warranty_start_date ?? null, null, 'chưa ghi ngày bảo hành');
  assert.equal((await ops.onCompleted(5, 3)).points_awarded, 0, 'văn phòng nghiệm thu sau không cộng lần 2');
  assert.deepEqual(repo.state.history.map((h) => [h.from, h.to, h.changedBy]),
    [['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 40], ['PARTIALLY_PAID_RECEIVABLE', 'READY_FOR_ACCEPTANCE', null]]);
  // Đơn chưa sửa xong (trả trước khi đang sửa) / đã hoàn thành: không đổi trạng thái.
  req.request_status = 'READY_FOR_REPAIR';
  assert.equal(await ops.settleAfterWork(5, 40), 'READY_FOR_REPAIR');
  // Đơn bảo hành 0đ sửa xong -> chờ nghiệm thu ngay.
  repo.state.requests[2].request_status = 'PENDING_PAYMENT';
  assert.equal(await ops.settleAfterWork(7, 40), 'READY_FOR_ACCEPTANCE');
});

test('Khách xác nhận trả tiền mặt / văn phòng xác nhận: đơn đã sửa xong chuyển sang chờ nghiệm thu, response trả trạng thái mới', async () => {
  const repo = fakeRepo();
  repo.state.requests[0].request_status = 'PENDING_PAYMENT';
  const { server, call } = await start(repo);
  try {
    // Khách báo đã trả: đơn VẪN chờ thanh toán cho tới khi có người xác nhận đã nhận tiền.
    const claim = await call('C1', 'POST', '/5/payments/confirm', { method: 'CASH' });
    assert.equal(claim.status, 200);
    assert.equal(claim.body.data.request_status, 'PENDING_PAYMENT');
    assert.equal(claim.body.data.payment_status, 'PENDING');
    // Văn phòng xác nhận tiền mặt -> dùng đúng khoản khách báo, đơn chuyển sang chờ nghiệm thu.
    const paid = await call('S1', 'POST', '/office/requests/5/payments/confirm', { method: 'CASH', note: 'Thợ nộp tiền về' });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.data.request_status, 'READY_FOR_ACCEPTANCE');
    assert.equal(paid.body.data.payment_status, 'PAID');
    assert.equal(repo.state.payments.length, 1, 'không ghi 2 khoản cho 1 lần trả');

    const repo2 = fakeRepo();
    repo2.state.requests[0].request_status = 'PARTIALLY_PAID_RECEIVABLE';
    const s2 = await start(repo2);
    try {
      const office = await s2.call('S1', 'POST', '/office/requests/5/payments/confirm', { method: 'CASH', note: 'Khách nộp tại quầy' });
      assert.equal(office.status, 200);
      assert.equal(office.body.data.request_status, 'READY_FOR_ACCEPTANCE');
      assert.equal(repo2.state.history[0].changedBy, 3);
    } finally { s2.server.close(); }
  } finally { server.close(); }
});

test('Thợ vừa nộp biên bản nhận thông báo tiền: khách báo trả tiền mặt, payOS báo tiền về, văn phòng xác nhận', async () => {
  const sent = [];
  const notifier = () => ({
    ...noopNotifier(),
    async requestPaymentTechnicians(requestId, n) { sent.push([String(requestId), n.type]); },
  });

  const emitted = [];
  const realtime = {
    toRequest(requestId, event, payload) { emitted.push(['request', String(requestId), event, payload.type]); },
    toOffice(event, payload) { emitted.push(['office', event, payload.type]); },
  };

  const repo = fakeRepo();
  repo.state.requests[0].request_status = 'PENDING_PAYMENT';
  const s1 = await start(repo, { notifier, realtime });
  try {
    assert.equal((await s1.call('C1', 'POST', '/5/payments/confirm', { method: 'CASH' })).status, 200);
    // Bấm lại: không tạo thông báo mới nhưng vẫn phát realtime để màn thợ / văn phòng tải lại.
    assert.equal((await s1.call('C1', 'POST', '/5/payments/confirm', { method: 'CASH' })).status, 200);
    assert.equal((await s1.call('S1', 'POST', '/office/requests/5/payments/confirm', { method: 'CASH' })).status, 200);
  } finally { s1.server.close(); }
  assert.deepEqual(sent, [['5', 'CASH_PAYMENT_CLAIMED'], ['5', 'PAYMENT_RECEIVED']]);
  assert.deepEqual(emitted, [['request', '5', 'request:updated', 'CASH_PAYMENT_CLAIMED'], ['office', 'request:updated', 'CASH_PAYMENT_CLAIMED']]);

  sent.length = 0;
  const repo2 = fakeRepo();
  repo2.state.requests[0].request_status = 'PENDING_PAYMENT';
  repo2.state.requests[0].preferred_payment_method = 'BANK_TRANSFER';
  const s2 = await start(repo2, { notifier });
  try {
    assert.equal((await s2.call('C1', 'POST', '/5/payments/vietqr')).status, 201);
    assert.equal((await s2.webhook(tx('N1'))).body.result, 'CONFIRMED');
  } finally { s2.server.close(); }
  assert.deepEqual(sent, [['5', 'PAYMENT_RECEIVED']]);
});

test('Đổi 2 chiều VietQR <-> Tiền mặt khi QR chưa trả: hủy giao dịch QR chờ (và link payOS), cho phép thợ thu tiền mặt', async () => {
  const repo = fakeRepo();
  const { server, call, payos } = await start(repo);
  try {
    const qr = await call('C1', 'POST', '/5/payments/vietqr');
    assert.equal(qr.status, 201);
    assert.equal(repo.state.payments[0].payment_status, 'PENDING');
    assert.equal(repo.state.online[0].transaction_status, 'INITIATED');

    // Đổi sang CASH -> hủy giao dịch QR đang chờ + hủy link trên payOS, preferred_payment_method = CASH
    const switched = await call('C1', 'PATCH', '/5/payment-method', { method: 'CASH' });
    assert.equal(switched.status, 200);
    assert.equal(switched.body.data.payment_method, 'CASH');
    assert.equal(repo.state.payments[0].payment_status, 'FAILED');
    assert.equal(repo.state.online[0].transaction_status, 'FAILED');
    assert.deepEqual(payos.cancelled, [['1', 'Huỷ: khách đổi sang tiền mặt']]);

    // Tạo lại QR rồi bấm xác nhận đã trả tiền mặt luôn -> hủy QR mới và ghi nhận cashClaim
    const qr2 = await call('C1', 'POST', '/5/payments/vietqr');
    assert.equal(qr2.status, 201);
    const cashClaim = await call('C1', 'POST', '/5/payments/confirm', { method: 'CASH' });
    assert.equal(cashClaim.status, 200);
    assert.equal(cashClaim.body.data.payment_method, 'CASH');
    assert.equal(cashClaim.body.data.cash_claim_pending, true);
    assert.equal(repo.state.payments[1].payment_status, 'FAILED');
    assert.equal(repo.state.online[1].transaction_status, 'FAILED');
    assert.equal(repo.state.payments[2].payment_method, 'CASH');
    assert.equal(repo.state.payments[2].payment_status, 'PENDING');
  } finally {
    server.close();
  }
});

// ---------------- Nghiệm thu tự động khi trả đủ qua payOS (tài liệu 22/11/2026) ----------------

// Repo giả có thêm các bước nghiệm thu tự động: tài khoản Hệ thống (id 1), biên bản, duyệt kết quả, bàn giao tiền mặt.
function autoRepo({ systemUserId = 1 } = {}) {
  const repo = fakeRepo();
  const { state } = repo;
  Object.assign(state, { acceptances: [], reviews: [], handovers: new Map(), systemUserId });
  const roleOf = (uid) => ({ 40: 'TECHNICIAN', 3: 'OFFICE_STAFF' })[uid] ?? null;
  Object.assign(repo, {
    context: {},
    async findSystemUserId() { return state.systemUserId; },
    async listAcceptances(rid) { return state.acceptances.filter((a) => String(a.request_id) === String(rid)); },
    async insertAcceptance(f) { const a = { acceptance_id: state.acceptances.length + 1, ...f }; state.acceptances.push(a); return a; },
    async latestVisit() { return { visit_id: 900 }; },
    async insertResultReview(f) { state.reviews.push(f); },
    async technicianOfVisit() { return 40; },
    async confirmedPaymentsWithHandover(ids) {
      return state.payments.filter((p) => ids.includes(String(p.request_id)) && p.payment_status === 'CONFIRMED')
        .map((p) => ({ ...p, receiver_role: roleOf(p.received_by), ...(state.handovers.get(p.payment_id) ?? {}) }));
    },
    async autoAcceptedRequestIds(ids) {
      return new Set(state.acceptances.filter((a) => a.customer_confirmation_method === 'PAYOS_AUTO'
        && ids.includes(String(a.request_id))).map((a) => String(a.request_id)));
    },
    async payosLinksOfRequest(rid) {
      return state.online.filter((t) => t.provider === 'PAYOS').map((t) => ({ ...t,
        payment_status: state.payments.find((p) => p.payment_id === t.payment_id)?.payment_status }))
        .filter((t) => String(state.payments.find((p) => p.payment_id === t.payment_id)?.request_id) === String(rid));
    },
    async pendingPayosLinks() {
      return state.online.filter((t) => t.provider === 'PAYOS'
        && state.payments.find((p) => p.payment_id === t.payment_id)?.payment_status === 'PENDING');
    },
  });
  return repo;
}

// Ghi lại thông báo / realtime để kiểm tra ai được báo.
function recorder() {
  const sent = [];
  const emitted = [];
  const notifier = () => ({
    ...noopNotifier(),
    async requestCustomer(id, n) { sent.push(['customer', String(id), n.type, n.body]); },
    async users(ids, n, requestId) { sent.push(['users', ids.map(String).join(','), n.type, String(requestId)]); },
    async permission(code, n, opts = {}) { sent.push(['permission', code, n.type, String(opts.requestId)]); },
  });
  const realtime = {
    toRequest() {}, toUser() {},
    toOffice(event, payload) { emitted.push([event, payload]); },
  };
  return { sent, emitted, notifier, realtime };
}

const todayVn = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const plusDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

test('Nghiệm thu tự động: thợ đã xong + payOS báo đủ tiền -> biên bản PASSED (Hệ thống, PAYOS_AUTO), bảo hành, COMPLETED, báo khách/thợ/văn phòng', async () => {
  const repo = autoRepo();
  const req = repo.state.requests[0];
  Object.assign(req, { request_status: 'PENDING_PAYMENT', preferred_payment_method: 'BANK_TRANSFER' });
  const rec = recorder();
  const { server, call, webhook } = await start(repo, { notifier: rec.notifier, realtime: rec.realtime });
  try {
    assert.equal((await call('C1', 'POST', '/5/payments/vietqr')).status, 201);
    assert.equal((await webhook(tx('N1'))).body.result, 'CONFIRMED');

    assert.equal(req.request_status, 'COMPLETED');
    assert.deepEqual(repo.state.acceptances.map((a) => [a.acceptance_outcome, a.customer_confirmation_method, a.recorded_by]),
      [['PASSED', 'PAYOS_AUTO', 1]]);
    // Giai đoạn 1 (tái khám 3 ngày) + Giai đoạn 2 (bảo hành dịch vụ 60 ngày) bắt đầu ngay ngày nghiệm thu (giờ VN).
    assert.deepEqual([req.warranty_start_date, req.warranty_end_date], [todayVn(), plusDays(todayVn(), 3)]);
    assert.deepEqual([req.membership_support_days, req.membership_support_end_date], [60, plusDays(todayVn(), 60)]);
    assert.deepEqual(repo.state.reviews.map((r) => [r.visit_id, r.review_outcome, r.reviewed_by]), [[900, 'APPROVED', 1]]);
    assert.deepEqual(repo.state.history.slice(-2).map((h) => [h.from, h.to, h.changedBy]),
      [['PENDING_PAYMENT', 'READY_FOR_ACCEPTANCE', null], ['READY_FOR_ACCEPTANCE', 'COMPLETED', 1]]);
    assert.equal(repo.state.points.filter((p) => p.reason_type === 'ORDER_COMPLETED').length, 1, 'cộng điểm đúng 1 lần');

    const types = rec.sent.map((s) => s.slice(0, 3).join(':'));
    assert.ok(types.includes('customer:5:REQUEST_COMPLETED'));
    assert.ok(rec.sent.find((s) => s[2] === 'REQUEST_COMPLETED')[3].includes(`đến hết ${plusDays(todayVn(), 60).split('-').reverse().join('/')}`));
    assert.ok(types.includes('users:40:ACCEPTANCE_APPROVED'));
    // Thông báo văn phòng gắn đơn 5 -> notifier thật phát request:updated { request_id: 5, type: 'ORDER_AUTO_COMPLETED' }.
    assert.deepEqual(rec.sent.find((s) => s[0] === 'permission'), ['permission', 'request.manage', 'ORDER_AUTO_COMPLETED', '5']);
    assert.deepEqual(rec.emitted, [], 'không phát sự kiện realtime riêng ngoài thông báo / đổi trạng thái');

    // Webhook gửi lại: không ghi tiền / biên bản lần 2.
    assert.equal((await webhook(tx('N1'))).body.result, 'DUPLICATE');
    assert.equal(repo.state.acceptances.length, 1);
  } finally { server.close(); }
});

test('Nghiệm thu tự động: trả trước khi thợ xong -> giữ trạng thái; thợ nộp biên bản mới tự hoàn thành', async () => {
  const repo = autoRepo();
  const req = repo.state.requests[0];
  Object.assign(req, { request_status: 'READY_FOR_REPAIR', preferred_payment_method: 'BANK_TRANSFER' });
  const { server, call, webhook } = await start(repo);
  try {
    assert.equal((await call('C1', 'POST', '/5/payments/vietqr')).status, 201);
    assert.equal((await webhook(tx('N2'))).body.result, 'CONFIRMED');
    assert.equal(req.request_status, 'READY_FOR_REPAIR', 'thợ chưa xong: chỉ ghi nhận tiền');
    assert.equal(repo.state.acceptances.length, 0);
  } finally { server.close(); }
  // Thợ nộp biên bản: đơn sang chờ thanh toán rồi settleAfterWork thấy đã đủ tiền payOS -> COMPLETED.
  req.request_status = 'PENDING_PAYMENT';
  const ops = createBillingOps(repo, { formulas: fakeFormulas, notify: noopNotifier });
  assert.equal(await ops.settleAfterWork(5, 40), 'COMPLETED');
  assert.equal(req.request_status, 'COMPLETED');
  assert.equal(repo.state.acceptances[0].customer_confirmation_method, 'PAYOS_AUTO');
});

test('Không tự nghiệm thu: có tiền mặt (hỗn hợp), văn phòng xác nhận chuyển khoản tay, biên bản FAILED, thiếu tài khoản Hệ thống, đơn 0đ', async () => {
  const opsOf = (repo) => createBillingOps(repo, { formulas: fakeFormulas, notify: noopNotifier });
  const payos = (amount, ref) => ({ request_id: 5, amount, payment_method: 'BANK_TRANSFER', payment_channel: 'ONLINE',
    payment_status: 'CONFIRMED', transaction_reference: ref });
  const cases = [
    ['hỗn hợp tiền mặt + payOS', (r) => {
      r.state.payments.push({ payment_id: 81, request_id: 5, amount: 100000, payment_method: 'CASH', payment_channel: 'DIRECT',
        payment_status: 'CONFIRMED', received_by: 40 });
      r.state.payments.push({ payment_id: 82, ...payos(200000, 'PAYOS-M1') });
    }],
    ['văn phòng xác nhận chuyển khoản tay (không có mã payOS)', (r) => { r.state.payments.push({ payment_id: 83, ...payos(300000, null) }); }],
    ['đã có biên bản FAILED', (r) => {
      r.state.payments.push({ payment_id: 84, ...payos(300000, 'PAYOS-F1') });
      r.state.acceptances.push({ acceptance_id: 9, request_id: 5, acceptance_outcome: 'FAILED' });
    }],
    ['thiếu tài khoản Hệ thống', (r) => {
      r.state.payments.push({ payment_id: 85, ...payos(300000, 'PAYOS-S1') });
      r.state.systemUserId = null;
    }],
  ];
  for (const [why, setup] of cases) {
    const repo = autoRepo();
    repo.state.requests[0].request_status = 'PENDING_PAYMENT';
    setup(repo);
    assert.equal(await opsOf(repo).settleAfterWork(5, 40), 'READY_FOR_ACCEPTANCE', why);
    assert.equal(repo.state.requests[0].request_status, 'READY_FOR_ACCEPTANCE', why);
    assert.equal(repo.state.acceptances.filter((a) => a.customer_confirmation_method === 'PAYOS_AUTO').length, 0, why);
    assert.equal(repo.state.requests[0].warranty_start_date ?? null, null, why);
  }
  // Đơn bảo hành 0đ: không có khoản payOS nào -> văn phòng nghiệm thu tay.
  const repo = autoRepo();
  repo.state.requests[2].request_status = 'PENDING_PAYMENT';
  assert.equal(await opsOf(repo).settleAfterWork(7, 40), 'READY_FOR_ACCEPTANCE');
});

test('Tóm tắt thanh toán cho web văn phòng: kênh trả, tình trạng nộp tiền mặt của thợ, đã tự nghiệm thu', async () => {
  const repo = autoRepo();
  repo.state.requests.push({ ...repo.state.requests[0], request_id: 8, request_code: 'REQ-8' },
    { ...repo.state.requests[0], request_id: 9, request_code: 'REQ-9' });
  const pay = (id, rid, amount, method, extra = {}) => repo.state.payments.push({ payment_id: id, request_id: rid, amount,
    payment_method: method, payment_channel: method === 'CASH' ? 'DIRECT' : 'ONLINE', payment_status: 'CONFIRMED', ...extra });
  pay(1, 5, 300000, 'BANK_TRANSFER', { transaction_reference: 'PAYOS-A' });
  repo.state.acceptances.push({ acceptance_id: 1, request_id: 5, acceptance_outcome: 'PASSED', customer_confirmation_method: 'PAYOS_AUTO' });
  pay(2, 8, 100000, 'CASH', { received_by: 40 });
  pay(3, 8, 200000, 'BANK_TRANSFER', { transaction_reference: 'PAYOS-B' });
  repo.state.handovers.set(2, { handover_id: 77, handover_status: 'SUBMITTED' });
  pay(4, 9, 300000, 'CASH', { received_by: 3 });
  const ops = createBillingOps(repo, { formulas: fakeFormulas });
  const s = await ops.paymentSummaries([5, 8, 9, 6]);
  assert.deepEqual(s.get('5'), { channel: 'PAYOS', amount_due: 300000, paid_amount: 300000, remaining_amount: 0, paid_in_full: true,
    cash_handover_status: null, cash_held_by_technician: 0, handover_ids: [], auto_accepted: true });
  assert.deepEqual(s.get('8'), { channel: 'MIXED', amount_due: 300000, paid_amount: 300000, remaining_amount: 0, paid_in_full: true,
    cash_handover_status: 'SUBMITTED', cash_held_by_technician: 100000, handover_ids: [77], auto_accepted: false });
  assert.equal(s.get('9').channel, 'CASH');
  assert.equal(s.get('9').cash_handover_status, null, 'văn phòng tự thu tiền mặt: không cần thợ nộp');
  assert.equal(s.get('6').channel, null, 'chưa trả gì');
  // Thợ chưa nộp / đợt bàn giao bị từ chối.
  repo.state.handovers.delete(2);
  assert.equal((await ops.paymentSummaries([8])).get('8').cash_handover_status, 'NOT_SUBMITTED');
  repo.state.handovers.set(2, { handover_id: 78, handover_status: 'REJECTED' });
  assert.equal((await ops.paymentSummaries([8])).get('8').cash_handover_status, 'REJECTED');
  repo.state.handovers.set(2, { handover_id: 79, handover_status: 'CONFIRMED' });
  const confirmed = (await ops.paymentSummaries([8])).get('8');
  assert.deepEqual([confirmed.cash_handover_status, confirmed.cash_held_by_technician], ['CONFIRMED', 0]);
});

test('Tra soát payOS (webhook mất): văn phòng bấm kiểm tra -> ghi nhận giao dịch + tự nghiệm thu; bấm lại không ghi trùng; quét định kỳ', async () => {
  const repo = autoRepo();
  const req = repo.state.requests[0];
  Object.assign(req, { request_status: 'PENDING_PAYMENT', preferred_payment_method: 'BANK_TRANSFER' });
  const payos = fakePayos();
  let paid = false;
  payos.getPaymentLink = async (id) => ({ id, orderCode: 1, amount: 300000, status: paid ? 'PAID' : 'PENDING',
    transactions: paid ? [{ reference: 'N7', amount: 300000, description: 'HR1', transactionDateTime: '2026-11-22 09:00:00',
      counterAccountBankName: 'MB Bank' }] : [] });
  const { server, call } = await start(repo, { payos });
  try {
    assert.equal((await call('C1', 'POST', '/5/payments/vietqr')).status, 201);
    const none = await call('S1', 'POST', '/office/requests/5/payments/check-payos');
    assert.equal(none.status, 200);
    assert.deepEqual([none.body.data.checked_links, none.body.data.credited_transactions, none.body.data.links[0].link_status], [1, 0, 'PENDING']);
    assert.equal(req.request_status, 'PENDING_PAYMENT');

    paid = true;
    const hit = await call('S1', 'POST', '/office/requests/5/payments/check-payos');
    assert.equal(hit.status, 200);
    assert.equal(hit.body.data.credited_transactions, 1);
    assert.deepEqual(hit.body.data.links[0].results, ['CONFIRMED']);
    assert.equal(req.request_status, 'COMPLETED', 'đủ tiền payOS -> tự động nghiệm thu như webhook');
    assert.equal(hit.body.data.bill.payment_summary.auto_accepted, true);
    assert.equal(hit.body.data.bill.payment_summary.channel, 'PAYOS');

    const again = await call('S1', 'POST', '/office/requests/5/payments/check-payos');
    assert.deepEqual(again.body.data.links[0].results, ['DUPLICATE']);
    assert.equal(repo.state.payments.filter((p) => p.payment_status === 'CONFIRMED').length, 1);

    assert.equal((await call('C1', 'POST', '/office/requests/5/payments/check-payos')).status, 403, 'khách không gọi được');
    assert.equal((await call('S1', 'POST', '/office/requests/99/payments/check-payos')).status, 404);
  } finally { server.close(); }

  const off = await start(autoRepo(), { payos: { configured: false } });
  try {
    assert.equal((await off.call('S1', 'POST', '/office/requests/5/payments/check-payos')).status, 503);
  } finally { off.server.close(); }

  // Quét định kỳ: link còn chờ -> hỏi payOS; cùng link không hỏi lại trong 5 phút.
  const repo2 = autoRepo();
  Object.assign(repo2.state.requests[0], { request_status: 'PENDING_PAYMENT', preferred_payment_method: 'BANK_TRANSFER' });
  const payos2 = fakePayos();
  let asked = 0;
  payos2.getPaymentLink = async (id) => { asked += 1; return { id, status: 'PAID', transactions: [
    { reference: 'N8', amount: 300000, description: 'HR1', transactionDateTime: '2026-11-22 09:05:00' }] }; };
  const svc = createBillingService({ transaction: (w) => w({}), repository: () => repo2, notifier: noopNotifier,
    realtime: { toOffice() {}, toRequest() {}, toUser() {} }, formulas: fakeFormulas, payos: payos2, payosChecksumKey: CHECKSUM,
    payosOptions: { returnUrl: 'https://hrmss.test/ok', cancelUrl: 'https://hrmss.test/cancel', linkTtlMinutes: 0, descriptionPrefix: 'HR' } });
  await svc.createVietQr(10, 5);
  const at = new Date();
  assert.equal(await svc.reconcilePendingPayos({ at }), 1);
  assert.equal(repo2.state.requests[0].request_status, 'COMPLETED');
  assert.equal(await svc.reconcilePendingPayos({ at: new Date(at.getTime() + 60e3) }), 0);
  assert.equal(asked, 1, 'link đã xử lý xong không còn chờ -> không hỏi lại');
  assert.equal(await createBillingService({ payos: { configured: false } }).reconcilePendingPayos(), 0, 'chưa cấu hình payOS -> bỏ qua');
});

test('Đang chờ xác nhận chuyển khoản: không ghi thêm tiền mặt (409 PAYMENT_IN_PROGRESS); văn phòng xác nhận đúng khoản đang chờ', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    assert.equal((await call('C1', 'POST', '/5/payments/vietqr')).status, 201);
    const cashPayments = () => repo.state.payments.filter((p) => p.payment_method === 'CASH');

    const officeCash = await call('S1', 'POST', '/office/requests/5/payments/confirm', { method: 'CASH' });
    assert.equal(officeCash.status, 409);
    assert.equal(officeCash.body.code, 'PAYMENT_IN_PROGRESS');

    // Dữ liệu lệch (đơn ghi tiền mặt nhưng vẫn còn link QR chờ): thợ cũng không được thu thêm.
    repo.state.requests[0].preferred_payment_method = 'CASH';
    const techCash = await call('T1', 'POST', '/technician/jobs/500/payments/confirm-cash');
    assert.equal(techCash.status, 409);
    assert.equal(techCash.body.code, 'PAYMENT_IN_PROGRESS');
    assert.equal(cashPayments().length, 0, 'không ghi khoản tiền mặt nào');

    const office = await call('S1', 'POST', '/office/requests/5/payments/confirm', { method: 'BANK_TRANSFER' });
    assert.equal(office.status, 200);
    assert.equal(repo.state.payments.length, 1, 'xác nhận khoản đang chờ, không tạo khoản mới');
    assert.equal(repo.state.payments[0].payment_status, 'CONFIRMED');
  } finally { server.close(); }
});

test('ensurePassedAcceptance: chưa có biên bản -> lập PASSED + bắt đầu bảo hành 2 giai đoạn + linh kiện; đã có -> dùng lại, không ghi đè', async () => {
  const calls = { inserted: [], updated: [], parts: [] };
  const request = { request_id: '7', request_type: 'STANDARD', customer_id: '5', warranty_days: 30,
    warranty_start_date: null, membership_support_end_date: null };
  const acceptances = [{ acceptance_id: 1, acceptance_outcome: 'FAILED' }];
  const repo = {
    async listAcceptances() { return acceptances; },
    async insertAcceptance(fields) { calls.inserted.push(fields); const row = { acceptance_id: 9, ...fields }; acceptances.push(row); return row; },
    async customerLifetimePoints() { return 0; },
    async updateRequest(id, fields) { calls.updated.push([String(id), fields]); Object.assign(request, fields); },
    async activateMaterialWarranties(id, startYmd) { calls.parts.push([String(id), startYmd]); return 2; },
  };
  const ops = createBillingOps(repo, { formulas: {} });
  const at = new Date('2026-11-29T03:00:00Z'); // 10:00 VN 29/11
  const first = await ops.ensurePassedAcceptance(request, { recordedBy: '3', method: 'PAPER', note: 'ghi chú', at });
  assert.equal(first.created, true);
  assert.deepEqual(calls.inserted.map((f) => [f.acceptance_outcome, f.customer_confirmation_method, String(f.recorded_by)]), [['PASSED', 'PAPER', '3']]);
  // Bảo hành bắt đầu ngay ngày nghiệm thu (VN): giai đoạn 1 tới 02/12, giai đoạn 2 = 29/11 + 30 ngày.
  assert.deepEqual([request.warranty_start_date, request.warranty_end_date, request.membership_support_end_date], ['2026-11-29', '2026-12-02', '2026-12-29']);
  assert.deepEqual(calls.parts, [['7', '2026-11-29']]);
  assert.equal(first.parts, 2);

  const again = await ops.ensurePassedAcceptance(request, { recordedBy: '4', method: 'PAPER', note: 'lần 2', at: new Date('2026-12-05T03:00:00Z') });
  assert.equal(again.created, false);
  assert.equal(calls.inserted.length, 1, 'không lập thêm biên bản');
  assert.equal(calls.updated.length, 1, 'bảo hành đã có thì không ghi đè ngày');
  assert.equal(request.warranty_start_date, '2026-11-29');
  // Repo giả thiếu hàm biên bản -> bỏ qua.
  assert.equal(await createBillingOps({}, { formulas: {} }).ensurePassedAcceptance(request, { recordedBy: '3', method: 'PAPER', note: 'x' }), null);
});
