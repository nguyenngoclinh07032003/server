// Bước văn phòng theo app mới (appmobile 1b7ae52): nghiệm thu biên bản thợ nộp (WF2), thẩm định bảo hành (WF4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createOfficeReviewsService } from '../src/modules/office-reviews/office-reviews.service.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';

const ACCOUNTS = {
  STAFF: { user_id: 3, username: 'staff01', role: { role_code: 'OFFICE_STAFF' }, permissions: ['request.manage'] },
  CUST: { user_id: 7, username: 'customer01', role: { role_code: 'CUSTOMER' }, permissions: ['request.read.own', 'request.create.own'] },
  TECH: { user_id: 4, username: 'tech01', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned', 'visit.update.assigned'] },
};
const sessionService = {
  async authenticate(token) {
    if (!ACCOUNTS[token]) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    return ACCOUNTS[token];
  },
};

function fakeRepo() {
  const state = {
    requests: [
      { request_id: 4, request_code: 'REQ-4', customer_id: 2, request_type: 'STANDARD', request_status: 'READY_FOR_ACCEPTANCE' },
      // Thợ sửa xong nhưng khách chưa trả đủ tiền -> chưa nghiệm thu được.
      { request_id: 12, request_code: 'REQ-12', customer_id: 2, request_type: 'STANDARD', request_status: 'PENDING_PAYMENT' },
      { request_id: 9, request_code: 'BH-9', customer_id: 1, request_type: 'WARRANTY', request_status: 'WARRANTY_PENDING', original_request_id: 5 },
      { request_id: 10, request_code: 'BH-10', customer_id: 1, request_type: 'WARRANTY', request_status: 'WARRANTY_PENDING', original_request_id: 5 },
      { request_id: 11, request_code: 'REQ-11', customer_id: 1, request_type: 'STANDARD', request_status: 'IN_PROGRESS' },
    ],
    history: [], reviews: [], cancelledVisits: [], fields: {},
  };
  const find = (id) => state.requests.find((r) => String(r.request_id) === String(id));
  return {
    state,
    async findRequest(id) { return find(id) ?? null; },
    async changeStatus({ requestId, from, to, changedBy, reason, fields = {} }) {
      Object.assign(find(requestId), fields, { request_status: to });
      state.fields[requestId] = fields;
      state.history.push({ requestId, from, to, changedBy, reason });
    },
    async latestVisit() { return { visit_id: 30, visit_status: 'WORK_COMPLETED' }; },
    async cancelScheduledVisits(id) { state.cancelledVisits.push(id); },
    async technicianOfVisit() { return 4; },
    async insertResultReview(f) { state.reviews.push(f); },
    async listQueue(statuses) {
      const rows = state.requests.filter((r) => statuses.includes(r.request_status));
      return { rows, count: rows.length };
    },
  };
}

// Lời gọi tự gán thợ (module dispatch) sau khi văn phòng duyệt bảo hành: [request_id, actorId].
const dispatched = [];
const spyDispatch = () => ({ async autoAssign(id, { actorId }) { dispatched.push([String(id), String(actorId)]); return { assigned: false, opened_to_market: true }; } });

async function start(repo, completedCalls, sent, extraBilling = {}) {
  const officeReviewsService = createOfficeReviewsService({ dispatch: spyDispatch,
    transaction: (w) => w({}), repository: () => repo,
    billing: () => ({ async outstanding(id) { return { remaining: String(id) === '12' ? 250000 : 0 }; },
      async onCompleted(id, by) { completedCalls.push([id, by]); return { warranty_start_date: '2026-11-09', warranty_end_date: '2027-01-08', points_awarded: 37, points_pending_formula: false }; },
      async ensurePassedAcceptance() { return null; },
      ...extraBilling }),
    notifier: () => ({
      async requestCustomer(id, n) { sent.push(['customer', id, n.type]); },
      async users(ids, n) { sent.push(['users', ids.join(','), n.type]); },
      async requestTechnicians() {},
    }),
  });
  const server = createApp({ sessionService, officeReviewsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/office/requests`;
  const call = async (token, method, path, body) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('Văn phòng: hàng chờ, nghiệm thu đạt -> COMPLETED + bảo hành + điểm + báo khách và thợ; chặn sai vai trò, sai trạng thái', async () => {
  const repo = fakeRepo(); const completed = []; const sent = [];
  const { server, call } = await start(repo, completed, sent);
  try {
    const queue = await call('STAFF', 'GET', '/');
    assert.equal(queue.status, 200);
    assert.deepEqual(queue.body.data.items.map((i) => i.request_code), ['REQ-4', 'BH-9', 'BH-10']);
    assert.equal((await call('STAFF', 'GET', '/?status=PENDING_PAYMENT')).body.data.items[0].request_code, 'REQ-12');

    // Sửa xong -> khách kiểm tra máy và thanh toán -> mới nghiệm thu: chưa trả đủ tiền thì 409.
    const unpaid = await call('STAFF', 'POST', '/12/acceptance', { decision: 'APPROVED' });
    assert.equal(unpaid.status, 409);
    assert.equal(unpaid.body.code, 'PAYMENT_REQUIRED');

    assert.equal((await call('CUST', 'POST', '/4/acceptance', { decision: 'APPROVED' })).status, 403, 'khách không duyệt được');
    assert.equal((await call('TECH', 'POST', '/4/acceptance', { decision: 'APPROVED' })).status, 403, 'thợ không tự duyệt');
    assert.equal((await call('STAFF', 'POST', '/4/acceptance', { decision: 'REJECTED' })).status, 400);

    const ok = await call('STAFF', 'POST', '/4/acceptance', { decision: 'APPROVED', note: 'Ảnh sau sửa đạt chuẩn' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.request_status, 'COMPLETED');
    assert.equal(ok.body.data.completion.points_awarded, 37);
    assert.deepEqual(completed, [[4, 3]], 'tính bảo hành + điểm đúng 1 lần');
    assert.equal(repo.state.reviews[0].review_outcome, 'APPROVED');
    assert.deepEqual(sent.map((s) => s[2]), ['REQUEST_COMPLETED', 'ACCEPTANCE_APPROVED']);
    assert.equal((await call('STAFF', 'POST', '/4/acceptance', { decision: 'APPROVED' })).status, 409, 'đã nghiệm thu');
    assert.equal((await call('STAFF', 'POST', '/11/acceptance', { decision: 'APPROVED' })).status, 409, 'thợ chưa nộp biên bản');
    assert.equal((await call('STAFF', 'POST', '/999/acceptance', { decision: 'APPROVED' })).status, 404);
  } finally { server.close(); }
});

test('Nghiệm thu đạt khi chưa lập biên bản: lập biên bản PASSED + bắt đầu bảo hành trước khi đơn COMPLETED', async () => {
  const repo = fakeRepo(); const completed = []; const sent = []; const ensured = [];
  const { server, call } = await start(repo, completed, sent, {
    async ensurePassedAcceptance(request, opts) {
      ensured.push({ requestId: String(request.request_id), status: request.request_status, ...opts });
      return { record: { acceptance_id: 77 }, created: true, warranty: null, support: null, parts: 0 };
    },
  });
  try {
    const ok = await call('STAFF', 'POST', '/4/acceptance', { decision: 'APPROVED' });
    assert.equal(ok.status, 200);
    assert.equal(ensured.length, 1);
    assert.equal(ensured[0].requestId, '4');
    assert.notEqual(ensured[0].status, 'COMPLETED', 'lập biên bản trước khi đổi trạng thái');
    assert.deepEqual([String(ensured[0].recordedBy), ensured[0].method], ['3', 'PAPER']);
    // Chưa trả đủ tiền -> không lập biên bản.
    assert.equal((await call('STAFF', 'POST', '/12/acceptance', { decision: 'APPROVED' })).status, 409);
    assert.equal(ensured.length, 1);
  } finally { server.close(); }
});

test('Văn phòng: duyệt bảo hành -> RECEIVED và gọi tự gán thợ; từ chối phải có lý do -> CANCELLED_BY_STAFF', async () => {
  const repo = fakeRepo(); const sent = [];
  const { server, call } = await start(repo, [], sent);
  try {
    const approve = await call('STAFF', 'POST', '/9/warranty-decision', { decision: 'APPROVED' });
    assert.equal(approve.status, 200);
    assert.equal(approve.body.data.request_status, 'RECEIVED');
    // Không tự mở chợ việc nữa: module dispatch tự gán thợ, không gán được mới mở cho thợ tự nhận.
    assert.equal(dispatched.at(-1)?.[0], '9', 'gọi tự gán thợ cho đơn 9');
    assert.equal((await call('STAFF', 'POST', '/9/warranty-decision', { decision: 'APPROVED' })).status, 409, 'đã duyệt');

    assert.equal((await call('STAFF', 'POST', '/10/warranty-decision', { decision: 'REJECTED' })).status, 400, 'thiếu lý do');
    const reject = await call('STAFF', 'POST', '/10/warranty-decision', { decision: 'REJECTED', note: 'Thiết bị đã tự ý tháo sửa ngoài HRMSS' });
    assert.equal(reject.status, 200);
    assert.equal(reject.body.data.request_status, 'CANCELLED_BY_STAFF');
    assert.deepEqual(repo.state.cancelledVisits, [10]);
    assert.deepEqual(sent.map((s) => s[2]), ['WARRANTY_APPROVED', 'WARRANTY_REJECTED']);
    assert.equal((await call('STAFF', 'POST', '/4/warranty-decision', { decision: 'APPROVED' })).status, 409, 'không phải đơn chờ thẩm định');
    assert.equal((await call('CUST', 'POST', '/9/warranty-decision', { decision: 'APPROVED' })).status, 403);
  } finally { server.close(); }
});

test('Gia hạn: văn phòng xem đề nghị đang chờ; duyệt dời giờ kết thúc + ghi lịch sử đổi lịch; từ chối phải có lý do', async () => {
  const repo = fakeRepo(); const sent = [];
  const visit = { visit_id: 31, request_id: 11, visit_number: 1, visit_status: 'IN_PROGRESS',
    scheduled_start: new Date(Date.now() - 3600_000), scheduled_end: new Date(Date.now() + 600_000),
    extension_status: 'PENDING', extension_reason: 'Chờ linh kiện', proposed_end: new Date(Date.now() + 7200_000),
    extension_requested_at: new Date() };
  const changes = []; const listCalls = [];
  Object.assign(repo, {
    async pendingExtensionVisit(id) { return String(id) === '11' && visit.extension_status === 'PENDING' ? { ...visit } : null; },
    async activeAssignmentOfVisit() { return { assignment_id: 50, technician_id: 4 }; },
    async updateVisit(_id, f) { Object.assign(visit, f); },
    async insertScheduleChange(f) { changes.push(f); },
    async listExtensions(statuses) {
      listCalls.push(statuses);
      return { rows: [{ ...visit, request: { request_id: 11, request_code: 'REQ-11', request_status: 'IN_PROGRESS' },
        assignments: [{ technician: { user_id: 4, username: 'tech01', employee_code: 'T01', profile: { full_name: 'Thợ A' } } }] }], count: 1 };
    },
  });
  const { server, call } = await start(repo, [], sent);
  try {
    // 'extensions' không bị hiểu nhầm là request_id của GET /:id.
    const list = await call('STAFF', 'GET', '/extensions');
    assert.equal(list.status, 200);
    assert.deepEqual(listCalls[0], ['PENDING']);
    assert.equal(list.body.data.items[0].technician.full_name, 'Thợ A');
    assert.equal(list.body.data.items[0].extension.status, 'PENDING');
    await call('STAFF', 'GET', '/extensions?status=ALL');
    assert.equal(listCalls[1], null);
    assert.equal((await call('STAFF', 'GET', '/extensions?status=BOGUS')).status, 400);
    assert.equal((await call('TECH', 'GET', '/extensions')).status, 403);

    assert.equal((await call('STAFF', 'POST', '/11/extension-decision', { decision: 'REJECTED' })).status, 400, 'từ chối cần lý do');
    assert.equal((await call('STAFF', 'POST', '/11/extension-decision',
      { decision: 'APPROVED', scheduled_end: new Date(Date.now() - 60_000).toISOString() })).status, 400, 'giờ mới phải sau hiện tại');
    assert.equal((await call('STAFF', 'POST', '/4/extension-decision', { decision: 'APPROVED' })).body.code, 'NO_PENDING_EXTENSION');

    const ok = await call('STAFF', 'POST', '/11/extension-decision', { decision: 'APPROVED' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.extension_status, 'APPROVED');
    assert.equal(ok.body.data.scheduled_end, visit.proposed_end.toISOString());
    assert.equal(visit.extension_decided_by, 3);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].assignment_id, 50);
    assert.equal(changes[0].new_end.getTime(), visit.proposed_end.getTime());
    assert.ok(changes[0].old_start && changes[0].old_end);
    assert.deepEqual(sent.map((s) => s[2]), ['EXTENSION_APPROVED', 'SCHEDULE_EXTENDED']);
    assert.equal((await call('STAFF', 'POST', '/11/extension-decision', { decision: 'APPROVED' })).status, 409, 'đã quyết rồi');

    // Đề nghị mới, không có proposed_end: duyệt phải tự nhập giờ; từ chối không dời lịch.
    Object.assign(visit, { extension_status: 'PENDING', proposed_end: null });
    assert.equal((await call('STAFF', 'POST', '/11/extension-decision', { decision: 'APPROVED' })).status, 400);
    const rej = await call('STAFF', 'POST', '/11/extension-decision', { decision: 'REJECTED', note: 'Khách không đồng ý chờ' });
    assert.equal(rej.status, 200);
    assert.equal(visit.extension_status, 'REJECTED');
    assert.equal(changes.length, 1);
    assert.equal(sent.at(-1)[2], 'EXTENSION_REJECTED');
  } finally { server.close(); }
});
