// Biên bản nghiệm thu (SUC-089→091) và hóa đơn chứng từ (SUC-092→093) của văn phòng.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createOfficeRecordsService } from '../src/modules/office-records/office-records.service.js';
import { AppError } from '../src/shared/utils/app-error.js';

const ACCOUNTS = {
  STAFF: { user_id: 3, username: 'staff01', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.manage'] },
  TECH: { user_id: 40, username: 'tech01', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned'] },
};
const sessionService = {
  async authenticate(token) {
    const s = ACCOUNTS[token];
    if (!s) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    return s;
  },
};

function fakeRepo() {
  const state = {
    requests: [
      { request_id: 1, request_code: 'REQ-1', request_status: 'IN_PROGRESS' },
      { request_id: 2, request_code: 'REQ-2', request_status: 'READY_FOR_ACCEPTANCE' },
      { request_id: 3, request_code: 'REQ-3', request_status: 'COMPLETED' },
    ],
    acceptances: [], invoices: [],
  };
  const now = () => new Date('2026-11-17T08:00:00Z');
  const byId = (list, key, id) => list.find((r) => String(r[key]) === String(id)) ?? null;
  return {
    state,
    async findRequest(id) { return byId(state.requests, 'request_id', id); },
    async finishedAt() { return null; },
    async listAcceptances(rid) { return state.acceptances.filter((a) => String(a.request_id) === String(rid)); },
    async findAcceptance(aid, rid) { const a = byId(state.acceptances, 'acceptance_id', aid); return a && String(a.request_id) === String(rid) ? a : null; },
    async insertAcceptance(f) {
      const a = { acceptance_id: state.acceptances.length + 1, acceptance_date: now(), created_at: now(), updated_at: now(), ...f };
      state.acceptances.push(a); return a;
    },
    async updateAcceptance(id, f) { const a = byId(state.acceptances, 'acceptance_id', id); Object.assign(a, f); return a; },
    async listInvoices(rid) { return state.invoices.filter((i) => String(i.request_id) === String(rid)); },
    async findInvoice(iid, rid) { const i = byId(state.invoices, 'invoice_id', iid); return i && String(i.request_id) === String(rid) ? i : null; },
    async findActiveInvoiceByReference(ref, except) {
      return state.invoices.find((i) => i.invoice_reference === ref && i.invoice_status !== 'CANCELLED' && String(i.invoice_id) !== String(except)) ?? null;
    },
    async insertInvoice(f) {
      const i = { invoice_id: state.invoices.length + 1, issued_date: '2026-11-17', invoice_status: 'ISSUED', created_at: now(), updated_at: now(), ...f };
      state.invoices.push(i); return i;
    },
    async updateInvoice(id, f) { const i = byId(state.invoices, 'invoice_id', id); Object.assign(i, f); return i; },
  };
}

async function start(repo) {
  const officeRecordsService = createOfficeRecordsService({ transaction: (w) => w({}), repository: () => repo });
  const server = createApp({ sessionService, officeRecordsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/office/requests`;
  const call = async (token, method, path, body) => {
    const r = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('Biên bản nghiệm thu: chỉ đơn đã sửa xong; tạo / xem / sửa; chặn sai quyền, dữ liệu sai', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    const body = { acceptance_outcome: 'PASSED', customer_confirmation_method: 'PAPER', notes: 'Khách ký biên bản giấy' };
    assert.equal((await call(null, 'POST', '/2/acceptance-records', body)).status, 401);
    assert.equal((await call('TECH', 'POST', '/2/acceptance-records', body)).status, 403);
    const notDone = await call('STAFF', 'POST', '/1/acceptance-records', body);
    assert.deepEqual([notDone.status, notDone.body.code], [409, 'REQUEST_NOT_FINISHED']);
    assert.equal((await call('STAFF', 'POST', '/999/acceptance-records', body)).status, 404);
    assert.equal((await call('STAFF', 'POST', '/2/acceptance-records', { ...body, customer_confirmation_method: 'EMAIL' })).status, 400);
    assert.equal((await call('STAFF', 'POST', '/2/acceptance-records', { ...body, request_id: 3 })).status, 400, 'trường lạ');
    assert.equal((await call('STAFF', 'POST', '/2/acceptance-records', { ...body, acceptance_date: '2099-01-01T00:00:00Z' })).status, 400, 'ngày tương lai');

    const created = await call('STAFF', 'POST', '/2/acceptance-records', body);
    assert.equal(created.status, 201);
    assert.equal(created.body.code, 'ACCEPTANCE_RECORD_CREATED');
    const rec = created.body.data.acceptance_record;
    assert.deepEqual([rec.acceptance_id, rec.request_id, rec.acceptance_outcome, rec.recorded_by], [1, 2, 'PASSED', 3]);
    assert.equal(repo.state.requests[1].request_status, 'READY_FOR_ACCEPTANCE', 'không đổi trạng thái đơn');

    const list = await call('STAFF', 'GET', '/2/acceptance-records');
    assert.equal(list.body.data.items.length, 1);
    assert.equal((await call('STAFF', 'GET', '/999/acceptance-records')).status, 404);

    const upd = await call('STAFF', 'PATCH', '/2/acceptance-records/1', { acceptance_outcome: 'FAILED', notes: 'Máy còn kêu' });
    assert.equal(upd.status, 200);
    assert.deepEqual([upd.body.data.acceptance_record.acceptance_outcome, upd.body.data.acceptance_record.notes], ['FAILED', 'Máy còn kêu']);
    assert.equal((await call('STAFF', 'PATCH', '/2/acceptance-records/1', {})).status, 400, 'không có trường nào');
    assert.equal((await call('STAFF', 'PATCH', '/3/acceptance-records/1', { notes: 'x' })).status, 404, 'biên bản của đơn khác');
  } finally { server.close(); }
});

test('Biên bản nghiệm thu: mỗi đơn chỉ một biên bản PASSED (tạo / sửa thành PASSED lần 2 -> 409); FAILED ghi nhiều lần được', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  const body = (outcome) => ({ acceptance_outcome: outcome, customer_confirmation_method: 'PAPER' });
  try {
    assert.equal((await call('STAFF', 'POST', '/2/acceptance-records', body('PASSED'))).status, 201); // biên bản 1
    const again = await call('STAFF', 'POST', '/2/acceptance-records', body('PASSED'));
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'ACCEPTANCE_ALREADY_PASSED');
    assert.equal(again.body.errors[0].message, '1', 'chỉ ra biên bản PASSED đang có');
    assert.equal((await call('STAFF', 'POST', '/2/acceptance-records', body('FAILED'))).status, 201); // biên bản 2
    assert.equal((await call('STAFF', 'POST', '/2/acceptance-records', body('FAILED'))).status, 201); // biên bản 3
    assert.equal((await call('STAFF', 'PATCH', '/2/acceptance-records/2', { acceptance_outcome: 'PASSED' })).body.code, 'ACCEPTANCE_ALREADY_PASSED');
    assert.equal((await call('STAFF', 'PATCH', '/2/acceptance-records/1', { notes: 'Sửa ghi chú biên bản đạt' })).status, 200, 'sửa chính biên bản PASSED vẫn được');
    // Đổi biên bản đạt cũ thành FAILED rồi mới đổi biên bản khác thành PASSED.
    assert.equal((await call('STAFF', 'PATCH', '/2/acceptance-records/1', { acceptance_outcome: 'FAILED' })).status, 200);
    assert.equal((await call('STAFF', 'PATCH', '/2/acceptance-records/2', { acceptance_outcome: 'PASSED' })).status, 200);
    assert.equal(repo.state.acceptances.filter((a) => a.acceptance_outcome === 'PASSED').length, 1);
  } finally { server.close(); }
});

test('Hóa đơn chứng từ: tạo / xem / đổi trạng thái; số hóa đơn không trùng; hóa đơn đã hủy không sửa được', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    const body = { invoice_reference: 'HD-0001', invoice_amount: '350000', issued_date: '2026-11-17' };
    assert.equal((await call('TECH', 'POST', '/3/invoices', body)).status, 403);
    assert.equal((await call('STAFF', 'POST', '/1/invoices', body)).body.code, 'REQUEST_NOT_FINISHED');
    assert.equal((await call('STAFF', 'POST', '/3/invoices', { ...body, invoice_amount: -1 })).status, 400);
    assert.equal((await call('STAFF', 'POST', '/3/invoices', { ...body, invoice_amount: '1.234' })).status, 400);
    assert.equal((await call('STAFF', 'POST', '/3/invoices', { ...body, issued_date: '2026-02-30' })).status, 400);

    const created = await call('STAFF', 'POST', '/3/invoices', body);
    assert.equal(created.status, 201);
    assert.deepEqual([created.body.data.invoice.invoice_amount, created.body.data.invoice.invoice_status], [350000, 'ISSUED']);
    const dup = await call('STAFF', 'POST', '/2/invoices', body);
    assert.deepEqual([dup.status, dup.body.code], [409, 'INVOICE_REFERENCE_EXISTS']);

    assert.equal((await call('STAFF', 'GET', '/3/invoices')).body.data.items.length, 1);
    const paid = await call('STAFF', 'PATCH', '/3/invoices/1', { invoice_status: 'PAID' });
    assert.equal(paid.body.data.invoice.invoice_status, 'PAID');
    assert.equal((await call('STAFF', 'PATCH', '/3/invoices/1', { invoice_status: 'BOGUS' })).status, 400);
    assert.equal((await call('STAFF', 'PATCH', '/3/invoices/1', { invoice_status: 'CANCELLED' })).status, 200);
    const locked = await call('STAFF', 'PATCH', '/3/invoices/1', { notes: 'sửa' });
    assert.deepEqual([locked.status, locked.body.code], [409, 'INVOICE_CANCELLED']);
    // Hóa đơn cũ đã hủy -> số hóa đơn dùng lại được.
    assert.equal((await call('STAFF', 'POST', '/3/invoices', body)).status, 201);
    assert.equal((await call('STAFF', 'PATCH', '/2/invoices/2', { notes: 'x' })).status, 404);
  } finally { server.close(); }
});
