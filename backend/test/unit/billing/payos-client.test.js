// Client payOS: chữ ký theo tài liệu payOS (payos.vn/docs/api, payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature),
// gọi API qua fetch giả (không gọi mạng thật).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  createPayosClient, payosSigningString, signPayosData, signPaymentRequest, verifyPayosSignature,
} from '../../../src/modules/billing/payos-client.js';

const KEY = 'checksum-key-for-tests';
const hmac = (text) => createHmac('sha256', KEY).update(text).digest('hex');

test('Chữ ký tạo link: đúng 5 trường amount, cancelUrl, description, orderCode, returnUrl theo alphabet', () => {
  const sig = signPaymentRequest({ orderCode: 12, amount: 300000, description: 'HR12', returnUrl: 'https://a.test/ok',
    cancelUrl: 'https://a.test/cancel' }, KEY);
  assert.equal(sig, hmac('amount=300000&cancelUrl=https://a.test/cancel&description=HR12&orderCode=12&returnUrl=https://a.test/ok'));
});

test('Chuỗi ký webhook: sắp key, null/"null"/"undefined" -> rỗng, bỏ undefined, mảng -> JSON có key sắp xếp, không URL-encode', () => {
  const text = payosSigningString({ orderCode: 1, amount: 3000, counterAccountName: null, z: 'null', y: 'undefined', skip: undefined,
    description: 'HR1 a&b', items: [{ quantity: 1, name: 'x' }] });
  assert.equal(text, 'amount=3000&counterAccountName=&description=HR1 a&b&items=[{"name":"x","quantity":1}]&orderCode=1&y=&z=');
  // Thứ tự key trong object gửi lên không ảnh hưởng chữ ký.
  assert.equal(signPayosData({ b: 1, a: 2 }, KEY), signPayosData({ a: 2, b: 1 }, KEY));
});

test('Kiểm chữ ký webhook: đúng khóa mới qua; sửa dữ liệu / sai khóa / chữ ký sai định dạng / data không phải object -> từ chối', () => {
  const data = { orderCode: 1, amount: 300000, reference: 'FT1', paymentLinkId: 'pl-1', code: '00' };
  const sig = signPayosData(data, KEY);
  assert.equal(verifyPayosSignature(data, sig, KEY), true);
  assert.equal(verifyPayosSignature(data, sig.toUpperCase(), KEY), true, 'hex không phân biệt hoa thường');
  assert.equal(verifyPayosSignature({ ...data, amount: 300001 }, sig, KEY), false);
  assert.equal(verifyPayosSignature(data, sig, 'khoa-khac'), false);
  assert.equal(verifyPayosSignature(data, 'abc', KEY), false);
  assert.equal(verifyPayosSignature(data, undefined, KEY), false);
  assert.equal(verifyPayosSignature([data], sig, KEY), false);
  assert.equal(verifyPayosSignature(data, sig, ''), false, 'chưa cấu hình khóa thì không tin');
});

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, ...init, body: init.body ? JSON.parse(init.body) : undefined });
    const out = await handler(url, init);
    if (out instanceof Error) throw out;
    return { ok: out.status < 400, status: out.status, json: async () => out.body };
  };
  fn.calls = calls;
  return fn;
}

const linkData = (over = {}) => ({ bin: '970422', accountNumber: 'V3CAS123', accountName: 'HRMSS', amount: 300000,
  description: 'HR12', orderCode: 12, currency: 'VND', paymentLinkId: 'pl-12', status: 'PENDING',
  checkoutUrl: 'https://pay.payos.vn/web/pl-12', qrCode: '000201', ...over });

test('createPaymentLink: gửi header x-client-id / x-api-key + chữ ký; tin dữ liệu trả về chỉ khi chữ ký response khớp', async () => {
  const data = linkData();
  const fetchImpl = fakeFetch(() => ({ status: 200, body: { code: '00', desc: 'success', data, signature: signPayosData(data, KEY) } }));
  const payos = createPayosClient({ clientId: 'cid', apiKey: 'akey', checksumKey: KEY, baseUrl: 'https://payos.test', fetchImpl });
  const input = { orderCode: 12, amount: 300000, description: 'HR12', returnUrl: 'https://a.test/ok', cancelUrl: 'https://a.test/cancel' };
  assert.deepEqual(await payos.createPaymentLink(input), data);
  const [c] = fetchImpl.calls;
  assert.equal(c.url, 'https://payos.test/v2/payment-requests');
  assert.equal(c.method, 'POST');
  assert.deepEqual([c.headers['x-client-id'], c.headers['x-api-key']], ['cid', 'akey']);
  assert.deepEqual(c.body, { ...input, signature: signPaymentRequest(input, KEY) });
  assert.equal('expiredAt' in c.body, false, 'không gửi expiredAt khi không đặt hạn');

  await payos.createPaymentLink({ ...input, expiredAt: 1795000000 });
  assert.equal(fetchImpl.calls[1].body.expiredAt, 1795000000);
});

test('createPaymentLink: chữ ký response sai, khác orderCode/số tiền, code khác "00", lỗi mạng, thiếu khóa -> lỗi rõ ràng', async () => {
  const input = { orderCode: 12, amount: 300000, description: 'HR12', returnUrl: 'https://a.test/ok', cancelUrl: 'https://a.test/cancel' };
  const client = (handler) => createPayosClient({ clientId: 'cid', apiKey: 'akey', checksumKey: KEY, fetchImpl: fakeFetch(handler) });
  const code = async (p) => { try { await p; return 'OK'; } catch (e) { return `${e.status} ${e.code}`; } };

  const data = linkData();
  assert.equal(await code(client(() => ({ status: 200, body: { code: '00', data, signature: signPayosData(data, 'khac') } }))
    .createPaymentLink(input)), '502 PAYOS_BAD_RESPONSE');
  const other = linkData({ amount: 1000 });
  assert.equal(await code(client(() => ({ status: 200, body: { code: '00', data: other, signature: signPayosData(other, KEY) } }))
    .createPaymentLink(input)), '502 PAYOS_BAD_RESPONSE');
  assert.equal(await code(client(() => ({ status: 200, body: { code: '231', desc: 'Đơn thanh toán đã tồn tại' } }))
    .createPaymentLink(input)), '502 PAYOS_ERROR');
  assert.equal(await code(client(() => ({ status: 401, body: { code: '01', desc: 'Unauthorized' } })).createPaymentLink(input)), '502 PAYOS_ERROR');
  assert.equal(await code(client(() => new TypeError('fetch failed')).createPaymentLink(input)), '502 PAYOS_UNAVAILABLE');
  const notConfigured = createPayosClient({ clientId: '', apiKey: 'akey', checksumKey: KEY });
  assert.equal(notConfigured.configured, false);
  assert.equal(await code(notConfigured.createPaymentLink(input)), '503 PAYOS_NOT_CONFIGURED');
});

test('cancelPaymentLink / getPaymentLink: đúng đường dẫn theo orderCode, gửi lý do hủy', async () => {
  const fetchImpl = fakeFetch(() => ({ status: 200, body: { code: '00', data: { status: 'CANCELLED' } } }));
  const payos = createPayosClient({ clientId: 'cid', apiKey: 'akey', checksumKey: KEY, baseUrl: 'https://payos.test', fetchImpl });
  assert.deepEqual(await payos.cancelPaymentLink(12, 'Huỷ: khách đổi sang tiền mặt'), { status: 'CANCELLED' });
  await payos.getPaymentLink('12');
  assert.deepEqual(fetchImpl.calls.map((c) => [c.method, c.url, c.body]), [
    ['POST', 'https://payos.test/v2/payment-requests/12/cancel', { cancellationReason: 'Huỷ: khách đổi sang tiền mặt' }],
    ['GET', 'https://payos.test/v2/payment-requests/12', undefined],
  ]);
});
