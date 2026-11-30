// Các API bổ sung cho app mobile: bảo hành, đánh giá của thợ, nhắc duyệt báo giá, ghi chú sửa chữa,
// checklist an toàn, khu vực làm việc, sửa / xóa ảnh. Repo giả, chạy qua HTTP thật của createApp.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { createUploadsService } from '../src/modules/uploads/uploads.service.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';

const DAY = 86400000;
const T = { C1: 'c1'.repeat(32), C2: 'c2'.repeat(32), TECH: 'b1'.repeat(32), TECH2: 'b2'.repeat(32) };
const accounts = {
  [T.C1]: { user_id: '10', role: { role_code: 'CUSTOMER' } },
  [T.C2]: { user_id: '20', role: { role_code: 'CUSTOMER' } },
  [T.TECH]: { user_id: '30', role: { role_code: 'TECHNICIAN' } },
  [T.TECH2]: { user_id: '40', role: { role_code: 'TECHNICIAN' } },
};
const sessionService = { async authenticate(t) { if (accounts[t]) return accounts[t]; throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.'); } };

async function start(services) {
  const server = createApp({ sessionService, ...services }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}
const noTx = async (work) => work({});

// ---------------- #2 Bảo hành ----------------
function warrantyRepo() {
  const completedAt = new Date(Date.now() - 10 * DAY);
  // Ngày VN (YYYY-MM-DD); bảo hành ghi lúc có biên bản nghiệm thu PASSED.
  const vnDay = (d) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
  const base = (over) => ({
    request_id: '1', request_code: 'REQ-1', customer_id: '1', request_type: 'STANDARD', request_status: 'COMPLETED',
    service_address_snapshot: '1 Đường Mẫu', contact_name_snapshot: 'Khách Mẫu', contact_phone_snapshot: '0900000000',
    site_condition: 'chung-cu', warranty_days: 60,
    warranty_start_date: vnDay(completedAt), warranty_end_date: vnDay(new Date(completedAt.getTime() + 60 * DAY)),
    items: [{ service_id: '5', service_name_snapshot: 'Vệ sinh điều hòa', selected_price: '200000.00', quantity: 2 }],
    status_history: [{ new_status: 'RECEIVED', changed_at: new Date(completedAt - DAY) }, { new_status: 'COMPLETED', changed_at: completedAt }],
    visits: [], quotations: [], ...over,
  });
  const requests = new Map([
    ['1', base()],
    ['2', base({ request_id: '2', request_code: 'REQ-2', request_status: 'IN_PROGRESS' })],
    ['3', base({ request_id: '3', request_code: 'REQ-3', warranty_start_date: vnDay(new Date(Date.now() - 61 * DAY)), warranty_end_date: vnDay(new Date(Date.now() - DAY)) })],
    ['5', base({ request_id: '5', request_code: 'REQ-5', warranty_days: null, warranty_start_date: null, warranty_end_date: null })],
    ['6', base({ request_id: '6', request_code: 'REQ-6', warranty_start_date: null, warranty_end_date: null })],
    ['4', base({ request_id: '4', request_code: 'REQ-4', customer_id: '2' })],
  ]);
  const inserted = [];
  return {
    inserted, requests,
    async findOrCreateCustomer(userId) { return { customer_id: userId === '10' ? '1' : '2', lifetime_points: 0 }; },
    async findRequestById(id, { customerId } = {}) {
      const r = requests.get(String(id));
      return r && (!customerId || r.customer_id === String(customerId)) ? structuredClone(r) : null;
    },
    async countWarrantyClaims(originalId) {
      return [...requests.values()].filter((r) => r.original_request_id === String(originalId) && r.request_code.startsWith('BH-')).length;
    },
    async findOpenWarrantyOf(originalId) {
      return [...requests.values()].find((r) => r.request_type === 'WARRANTY' && r.original_request_id === String(originalId)
        && !['COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF'].includes(r.request_status)) || null;
    },
    async insertServiceRequest({ request, items }) {
      const id = String(100 + inserted.length);
      inserted.push({ request, items });
      requests.set(id, { ...request, request_id: id, original_request_id: String(request.original_request_id), items, status_history: [], visits: [], quotations: [] });
      return id;
    },
  };
}

test('Bảo hành: tạo đơn WARRANTY 0đ trỏ đơn gốc; chặn đơn chưa xong, hết hạn, đã có bảo hành đang mở, đơn người khác', async () => {
  const repo = warrantyRepo();
  const customerRequestsService = createCustomerRequestsService({ dispatch: noopDispatch, transaction: noTx, repository: () => repo, notifier: noopNotifier, billing: () => ({ async bookingPricing() { return { amounts: null, voucher: null, pricing_pending: true }; }, async consumeWalletVoucher() {}, async releaseWalletVoucher() { return false; } }) });
  const { server, call } = await start({ customerRequestsService });
  const warranty = (id, body = {}, token = T.C1) => call('POST', `/customer/requests/${id}/warranty`, body, token);
  try {
    assert.equal((await warranty(2)).body.code, 'WARRANTY_NOT_STARTED');
    assert.equal((await warranty(3)).body.code, 'WARRANTY_EXPIRED');
    assert.equal((await warranty(5)).body.code, 'WARRANTY_NOT_STARTED', 'dịch vụ không có bảo hành nhưng chưa nghiệm thu PASSED -> chưa bắt đầu 3 ngày tái khám');
    assert.equal((await warranty(6)).body.code, 'WARRANTY_NOT_STARTED', 'chưa có biên bản nghiệm thu PASSED');
    assert.equal((await warranty(4)).status, 404, 'đơn của khách khác');
    assert.equal((await warranty(1, { note: 'x'.repeat(1001) })).status, 400);
    assert.equal((await warranty(1, { price: 0 })).status, 400, 'không nhận trường lạ');

    const ok = await warranty(1, { note: 'Máy lại chảy nước <script>x</script>' });
    assert.equal(ok.status, 201);
    const { request, items } = repo.inserted[0];
    assert.deepEqual([request.request_type, String(request.original_request_id), request.request_status], ['WARRANTY', '1', 'WARRANTY_PENDING']);
    assert.equal(request.request_code, 'BH-REQ-1', 'mã bảo hành = BH- + mã đơn gốc');
    assert.equal(request.service_address_snapshot, '1 Đường Mẫu');
    assert.ok(!request.problem_description.includes('<script>'));
    assert.deepEqual(items.map((i) => [i.selected_price, i.quantity]), [[0, 2]]);
    const until = new Date(ok.body.data.warranty_until).getTime();
    assert.ok(Math.abs(until - (Date.now() + 50 * DAY)) < 1.5 * DAY, 'hạn = ngày hết hạn ghi trong đơn (cuối ngày VN)');

    const again = await warranty(1);
    assert.equal(again.body.code, 'WARRANTY_ALREADY_OPEN');
    // Lần bảo hành trước đã xong -> lần sau đánh số -2.
    repo.requests.get('100').request_status = 'COMPLETED';
    assert.equal((await warranty(1)).status, 201);
    assert.equal(repo.inserted[1].request.request_code, 'BH-REQ-1-2');
    assert.equal((await warranty(100)).body.code, 'NOT_WARRANTABLE', 'không bảo hành đơn bảo hành');
    assert.equal((await warranty(1, {}, T.TECH)).status, 403);
  } finally { server.close(); }
});

// ---------------- #3 #4 #5 #6 #9 phía thợ ----------------
function techRepo() {
  const state = {
    progress: [], visitFields: {}, reminders: [], workArea: 'Cầu Giấy',
    reviews: [
      { review_id: '2', request_id: '8', rating: 4, review_text: 'Ổn', created_at: new Date(), request: { request_code: 'REQ-8' } },
      { review_id: '1', request_id: '7', rating: 5, review_text: 'Tốt', created_at: new Date(), request: { request_code: 'REQ-7' } },
    ],
    job: {
      assignment_id: '500', technician_id: '30', assignment_status: 'ACTIVE', visit_id: '100', assigned_at: new Date(),
      visit: {
        visit_id: '100', request_id: '1', visit_number: 1, visit_status: 'IN_PROGRESS',
        request: { request_id: '1', request_code: 'REQ-1', request_status: 'IN_PROGRESS', quotations: [], items: [] },
      },
    },
  };
  return {
    state,
    async findJob(id) { return String(id) === '500' ? structuredClone(state.job) : null; },
    async updateVisit(_id, f) { Object.assign(state.visitFields, f); Object.assign(state.job.visit, f); },
    async updateAssignment(_id, f) { Object.assign(state.job, f); },
    async endSupportsOfVisit() {},
    async changeRequestStatus({ to }) { state.job.visit.request.request_status = to; },
    async lastProgressPercent() { return state.progress.at(-1)?.percent ?? 0; },
    async insertProgress(p) { state.progress.push(p); },
    async lastQuoteReminderAt() { return state.reminders.at(-1) ?? null; },
    async reviewStats() { return { avg: '4.5', count: '2', five_star: '1' }; },
    async listReviews(_t, { page, limit }) { return { rows: state.reviews.slice((page - 1) * limit, page * limit), count: state.reviews.length }; },
    async findWorkArea() { return { work_area: state.workArea }; },
    async listOwnSpecialties() { return [{ category_id: '22', category: { category_name: 'Điện tử', is_active: true } }, { category_id: '18', category: { category_name: 'Điện lạnh', is_active: true } }]; },
    async updateWorkArea(_t, v) { state.workArea = v; return 1; },
  };
}

test('Thợ: đánh giá của mình, nhắc duyệt báo giá (chống spam), ghi chú sửa chữa, checklist an toàn, khu vực làm việc', async () => {
  const repo = techRepo();
  const sent = [];
  const notifier = () => ({ async users() {}, async requestTechnicians() {}, async requestCustomer(_r, n) { sent.push(n); if (n.type === 'QUOTE_REMINDER') repo.state.reminders.push(new Date()); } });
  const technicianJobsService = createTechnicianJobsService({ dispatch: noopDispatch, transaction: noTx, repository: () => repo, notifier, billing: () => ({ async onCompleted() { return { warranty_start_date: '2026-11-09', warranty_end_date: '2027-01-08', points_awarded: 0, points_pending_formula: false }; }, async recordCashByTechnician() { return { amount: 0 }; }, async settleAfterWork() { return 'PENDING_PAYMENT'; } }) });
  const { server, call } = await start({ technicianJobsService });
  const tech = (method, path, body, token = T.TECH) => call(method, path, body, token);
  try {
    // #4 đánh giá
    const reviews = (await tech('GET', '/technician/jobs/reviews?limit=1')).body.data;
    assert.deepEqual(reviews.summary, { rating_average: 4.5, rating_count: 2, five_star_count: 1, satisfaction_percent: 50 });
    assert.deepEqual(reviews.items.map((r) => [r.request_code, r.rating]), [['REQ-8', 4]]);
    assert.equal(reviews.pagination.totalPages, 2);
    assert.equal((await tech('GET', '/technician/jobs/reviews', undefined, T.C1)).status, 403);

    // #5 nhắc duyệt báo giá
    assert.equal((await tech('POST', '/technician/jobs/500/remind-quote')).body.code, 'NO_PENDING_QUOTATION');
    repo.state.job.visit.request.quotations = [{ quotation_id: '9', quotation_status: 'SENT' }];
    assert.equal((await tech('POST', '/technician/jobs/500/remind-quote')).status, 200);
    assert.equal((await tech('POST', '/technician/jobs/500/remind-quote')).status, 429, 'nhắc lại trong 10 phút bị chặn');
    assert.equal((await tech('POST', '/technician/jobs/500/remind-quote', undefined, T.TECH2)).status, 404);
    assert.equal(sent.filter((n) => n.type === 'QUOTE_REMINDER').length, 1);

    // #6 tiến độ & ghi chú
    assert.equal((await tech('POST', '/technician/jobs/500/progress', { progress_percent: 40 })).status, 201);
    assert.equal((await tech('POST', '/technician/jobs/500/progress', { note: 'Đã thay tụ quạt' })).status, 201);
    assert.deepEqual(repo.state.progress.map((p) => [p.percent, p.note]), [[40, null], [40, 'Đã thay tụ quạt']]);
    assert.ok(sent.some((n) => n.type === 'REPAIR_NOTE'));
    assert.equal((await tech('POST', '/technician/jobs/500/progress', {})).status, 400, 'phải có % hoặc ghi chú');

    // #3 checklist an toàn khi hoàn thành
    assert.equal((await tech('PATCH', '/technician/jobs/500/complete', { work_performed: 'Vệ sinh xong', safety_checklist: 'x' })).status, 400);
    repo.state.job.visit.request.quotations = [];
    const done = await tech('PATCH', '/technician/jobs/500/complete', {
      work_performed: 'Vệ sinh dàn lạnh xong', safety_checklist: ['Đã chạy thử ≥15 phút', 'Đã dọn dẹp<script>x</script>'],
    });
    assert.equal(done.status, 200);
    assert.equal(repo.state.visitFields.safety_checklist.length, 2);
    assert.ok(!repo.state.visitFields.safety_checklist[1].includes('<script>'));
    assert.equal(repo.state.job.visit.request.request_status, 'PENDING_PAYMENT');

    // #9 khu vực làm việc
    const profile = (await tech('GET', '/technician/profile')).body.data;
    assert.equal(profile.work_area, 'Cầu Giấy');
    // Thợ xem được chuyên môn của chính mình.
    assert.deepEqual(profile.specialties, [{ category_id: 22, category_name: 'Điện tử', is_active: true }, { category_id: 18, category_name: 'Điện lạnh', is_active: true }]);
    assert.equal(profile.accepts_all_categories, false);
    assert.equal((await tech('PATCH', '/technician/profile', { work_area: 'Hà Đông' })).body.data.work_area, 'Hà Đông');
    assert.equal((await tech('PATCH', '/technician/profile', { work_area: 'H' })).status, 400);
    assert.equal((await tech('PATCH', '/technician/profile', { work_area: 'Hà Đông', user_id: '40' })).status, 400, 'không nhận user_id');
    assert.equal((await tech('GET', '/technician/profile', undefined, T.C1)).status, 403);
  } finally { server.close(); }
});

// ---------------- #7 Sửa / xóa ảnh ----------------
function uploadsRepo() {
  const rows = new Map([
    ['1', { attachment_id: '1', request_id: null, visit_id: '100', uploaded_by: '30', evidence_type: 'BEFORE_REPAIR', storage_reference: 'r1', description: null }],
    ['2', { attachment_id: '2', request_id: '1', visit_id: null, uploaded_by: '10', storage_reference: 'r2', description: 'cũ' }],
    ['3', { attachment_id: '3', request_id: null, visit_id: '200', uploaded_by: '30', evidence_type: 'AFTER_REPAIR', storage_reference: 'r3' }],
  ]);
  return {
    rows,
    async findAttachmentById(id) { return rows.get(String(id)) ? { ...rows.get(String(id)) } : null; },
    async technicianActiveOnVisit(t, visitId) { return t === '30' && String(visitId) === '100'; },
    async findCustomerRequest(requestId, userId) { return String(requestId) === '1' && userId === '10' ? { request_id: '1', request_status: 'IN_PROGRESS' } : null; },
    async updateDescription(id, d) { rows.get(String(id)).description = d; },
    async deleteAttachment(id) { rows.delete(String(id)); },
  };
}

test('Ảnh: chỉ người tải lên được sửa ghi chú / xóa; thợ chỉ khi việc còn làm; người khác nhận 404', async () => {
  const repo = uploadsRepo();
  const storage = { deliveryUrl: (ref) => `https://img.example.test/${ref}` };
  const uploadsService = createUploadsService({ repository: () => repo, storage });
  const { server, call } = await start({ uploadsService });
  try {
    const edit = await call('PATCH', '/uploads/1', { description: 'Dàn lạnh bám bụi <script>x</script>' }, T.TECH);
    assert.equal(edit.status, 200);
    assert.ok(!repo.rows.get('1').description.includes('<script>'));
    assert.equal((await call('PATCH', '/uploads/1', { description: 'x' }, T.TECH2)).status, 404, 'thợ khác');
    assert.equal((await call('PATCH', '/uploads/1', { description: 'x' }, T.C1)).status, 404, 'khách không sửa ảnh của thợ');
    assert.equal((await call('PATCH', '/uploads/3', { description: 'x' }, T.TECH)).body.code, 'JOB_NOT_ACTIVE');
    assert.equal((await call('PATCH', '/uploads/2', { description: '' }, T.C1)).body.data.attachment.description, null);
    assert.equal((await call('PATCH', '/uploads/2', { note: 'x' }, T.C1)).status, 400);

    assert.equal((await call('DELETE', '/uploads/2', undefined, T.C2)).status, 404);
    assert.equal((await call('DELETE', '/uploads/2', undefined, T.C1)).status, 200);
    assert.equal(repo.rows.has('2'), false);
    assert.equal((await call('DELETE', '/uploads/abc', undefined, T.C1)).status, 400);
  } finally { server.close(); }
});

// ---------------- #8 Khách tự xóa tài khoản ----------------
test('Xóa tài khoản: chỉ khách, đúng mật khẩu, không còn đơn mở; xóa mềm INACTIVE rồi thu hồi phiên', async () => {
  const { createAuthService } = await import('../src/modules/auth/auth.service.js');
  const { hashPassword } = await import('../src/shared/utils/password.js');
  const hash = await hashPassword('Customer123!');
  const accountsById = {
    10: { account_status: 'ACTIVE', role_code: 'CUSTOMER', password_hash: hash, open: 0 },
    11: { account_status: 'ACTIVE', role_code: 'CUSTOMER', password_hash: hash, open: 2 },
    30: { account_status: 'ACTIVE', role_code: 'TECHNICIAN', password_hash: hash, open: 0 },
  };
  const calls = [];
  const service = createAuthService({ transaction: (fn) => fn({}), repository: () => ({
    findCredentialsByUserId: async (id) => accountsById[id] ? { ...accountsById[id] } : null,
    countOpenCustomerRequests: async (id) => accountsById[id].open,
    updateAccountStatus: async (id, status) => { calls.push(['status', id, status]); accountsById[id].account_status = status; },
  }) });
  const session = { logoutAll: async (id) => { calls.push(['revoke', id]); } };
  const del = (id, body) => service.deleteOwnAccount(id, body, session);

  await assert.rejects(del('10', { password: 'Sai12345!' }), { status: 400, code: 'INVALID_PASSWORD' });
  await assert.rejects(del('10', {}), { status: 400 });
  await assert.rejects(del('30', { password: 'Customer123!' }), { status: 403 }, 'thợ không tự xóa');
  await assert.rejects(del('11', { password: 'Customer123!' }), { code: 'HAS_OPEN_REQUESTS' });
  assert.deepEqual(calls, []);
  assert.deepEqual(await del('10', { password: 'Customer123!' }), { deleted: true });
  assert.deepEqual(calls, [['status', '10', 'INACTIVE'], ['revoke', '10']]);
  await assert.rejects(del('10', { password: 'Customer123!' }), { status: 401 }, 'đã xóa thì không xóa lại');
});
