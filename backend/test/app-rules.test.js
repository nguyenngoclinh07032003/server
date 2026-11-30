// Luật nghiệp vụ khớp app: lọc đơn mở theo chuyên môn, chặn hủy sát giờ hẹn, voucher xin lỗi khi trả việc,
// giới hạn số lần gọi theo tài khoản. Repo giả, chạy qua HTTP thật của createApp.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { AppError } from '../src/shared/utils/app-error.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { createLoyaltyService } from '../src/modules/loyalty/loyalty.service.js';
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
const noTx = async (work) => work({});

async function start(services, session = sessionService) {
  const server = createApp({ sessionService: session, ...services }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('Đơn mở: thợ có chuyên môn chỉ thấy / nhận đơn mà MỌI dịch vụ thuộc danh mục của mình; chưa gán chuyên môn thì thấy hết', async () => {
  const item = (id, serviceId) => ({ request_service_id: id, service_id: serviceId, service_name_snapshot: `DV ${serviceId}`, selected_price: '100000' });
  const requests = [
    { request_id: '1', request_code: 'R1', request_status: 'RECEIVED', service_address_snapshot: 'A', items: [item('1', '80')] },
    { request_id: '2', request_code: 'R2', request_status: 'RECEIVED', service_address_snapshot: 'B', items: [item('2', '89')] },
    { request_id: '3', request_code: 'R3', request_status: 'RECEIVED', service_address_snapshot: 'C', items: [item('3', '80'), item('4', '89')] },
  ];
  const skills = { 30: ['18'], 40: [] }; // thợ 30: Điện lạnh (18); thợ 40: chưa gán chuyên môn
  const categoryOf = { 80: '18', 89: '19' };
  let accepted = null;
  let mapCalls = 0;
  const repo = {
    async listOpenRequests() { return structuredClone(requests); },
    async technicianCategoryIds(t) { return skills[t] ?? []; },
    async serviceCategoryMap(ids) { mapCalls += 1; return new Map(ids.map((id) => [String(id), categoryOf[id]])); },
    async findRequestServiceIds(id) { return requests.find((r) => r.request_id === String(id)).items.map((i) => i.service_id); },
    async countActiveJobs() { return 0; },
    async acceptOpenRequest({ requestId }) { accepted = String(requestId); return '500'; },
    async findJob() { return null; },
  };
  const technicianJobsService = createTechnicianJobsService({ dispatch: noopDispatch, transaction: noTx, repository: () => repo, notifier: noopNotifier });
  const { server, call } = await start({ technicianJobsService });
  try {
    const mine = (await call('GET', '/technician/jobs/open-requests', undefined, T.TECH)).body.data.items.map((r) => r.request_code);
    assert.deepEqual(mine, ['R1'], 'R2 khác chuyên môn, R3 có 1 dịch vụ khác chuyên môn');
    assert.equal(mapCalls, 1, 'chỉ 1 truy vấn dịch vụ -> danh mục cho cả danh sách');
    const all = (await call('GET', '/technician/jobs/open-requests', undefined, T.TECH2)).body.data.items.map((r) => r.request_code);
    assert.deepEqual(all, ['R1', 'R2', 'R3']);

    const denied = await call('POST', '/technician/jobs/open-requests/3/accept', undefined, T.TECH);
    assert.equal(denied.body.code, 'SPECIALTY_MISMATCH');
    assert.equal(accepted, null);
    await call('POST', '/technician/jobs/open-requests/1/accept', undefined, T.TECH);
    assert.equal(accepted, '1');
  } finally { server.close(); }
});

test('Hủy đơn: đơn đã có thợ còn ≤ 1 giờ tới giờ hẹn / đã qua giờ hẹn thì không tự hủy được; đơn chưa có thợ hủy tự do (như app 17e42ab)', async () => {
  const at = (ms) => new Date(Date.now() + ms);
  // [giờ hẹn, trạng thái]: 1-4 đã có thợ (ASSIGNED); 5-6 chưa có thợ (RECEIVED) sát giờ / đã qua giờ.
  const reqs = {
    1: [at(30 * 60000), 'ASSIGNED'], 2: [at(-10 * 60000), 'ASSIGNED'], 3: [at(3 * 3600000), 'ASSIGNED'], 4: [null, 'ASSIGNED'],
    5: [at(10 * 60000), 'RECEIVED'], 6: [at(-30 * 60000), 'RECEIVED'],
  };
  const cancelled = [];
  const repo = {
    async findOrCreateCustomer() { return { customer_id: '1' }; },
    async findRequestById(id) {
      if (!(id in reqs)) return null;
      const [preferred, status] = reqs[id];
      return { request_id: String(id), request_code: `R${id}`, customer_id: '1', request_status: status, preferred_time: preferred, items: [], visits: [], status_history: [], quotations: [] };
    },
    async cancelRequest({ requestId }) { cancelled.push(String(requestId)); },
  };
  const customerRequestsService = createCustomerRequestsService({ dispatch: noopDispatch, transaction: noTx, repository: () => repo, notifier: noopNotifier, billing: () => ({ async bookingPricing() { return { amounts: null, voucher: null, pricing_pending: true }; }, async consumeWalletVoucher() {}, async releaseWalletVoucher() { return false; } }) });
  const { server, call } = await start({ customerRequestsService });
  const cancel = (id) => call('PATCH', `/customer/requests/${id}/cancel`, { reason: 'Bận việc đột xuất' }, T.C1);
  try {
    const near = await cancel(1);
    assert.equal(near.body.code, 'CANCEL_TOO_LATE');
    assert.match(near.body.message, /minutes until the appointment/);
    assert.equal((await cancel(2)).body.code, 'CANCEL_TOO_LATE');
    assert.equal((await cancel(3)).status, 200);
    assert.equal((await cancel(4)).status, 200, 'chưa chọn giờ hẹn thì hủy được');
    assert.equal((await cancel(5)).status, 200, 'chưa có thợ: còn 10 phút vẫn hủy được');
    assert.equal((await cancel(6)).status, 200, 'chưa có thợ: đã qua giờ hẹn (quá hạn tiếp nhận) vẫn hủy được');
    assert.deepEqual(cancelled, ['3', '4', '5', '6']);
  } finally { server.close(); }
});

test('Trả việc sát giờ hẹn: phát XINLOI20; trả việc trong 15 phút đầu, còn xa giờ hẹn: không phát', async () => {
  const wallet = [];
  const mkRepo = (assignedAgoMs, startInMs) => {
    const job = {
      assignment_id: '500', technician_id: '30', assignment_status: 'ACTIVE', visit_id: '100',
      assigned_at: new Date(Date.now() - assignedAgoMs), travel_started_at: null,
      visit: {
        visit_id: '100', request_id: '1', visit_status: 'SCHEDULED', scheduled_start: new Date(Date.now() + startInMs),
        request: { request_id: '1', request_code: 'R1', request_status: 'ASSIGNED', quotations: [] },
      },
    };
    return {
      async findJob() { return structuredClone(job); },
      async updateAssignment() {}, async updateVisit() {}, async changeRequestStatus() {}, async insertDecline() {}, async rejectPendingQuotations() {},
      async findActiveVoucherTemplate(p) { return p === 'XINLOI20' ? { voucher_id: '9', code_prefix: p, label: 'Xin lỗi 20k', valid_days: 30 } : null; },
      async customerIdOfRequest() { return '77'; },
      async hasIssuedVoucher() { return wallet.length > 0; },
      async walletCodeExists() { return false; },
      async insertWalletVoucher(f) { wallet.push(f); return f; },
    };
  };
  const run = (repo) => createTechnicianJobsService({ dispatch: noopDispatch, transaction: noTx, repository: () => repo, notifier: noopNotifier })
    .releaseJob('30', '500', { reason: 'Có việc gấp' });

  const near = await run(mkRepo(5 * 60000, 60 * 60000));
  assert.deepEqual([near.release.severity, near.release.apology_voucher_issued], ['NEAR', true]);
  assert.match(wallet[0].voucher_code, /^XINLOI20[A-Z0-9]{6}$/);
  assert.equal(wallet[0].source_request_id, '1');
  assert.ok(wallet[0].expires_at > new Date(Date.now() + 29 * DAY), 'hết hạn theo valid_days của mẫu');

  const again = await run(mkRepo(5 * 60000, 60 * 60000));
  assert.equal(again.release.apology_voucher_issued, false, 'mỗi đơn chỉ phát 1 lần mỗi loại');

  const free = await run(mkRepo(5 * 60000, 5 * 3600000));
  assert.deepEqual([free.release.severity, free.release.apology_voucher_issued], ['FREE', false]);
  assert.equal(wallet.length, 1);
});

test('Giới hạn: đổi điểm đếm theo tài khoản, vượt thì 429 và không vào tới service', async () => {
  const counts = {};
  const limited = {
    ...sessionService,
    async allowUserAction(action, userId) {
      const key = `${action}:${userId}`;
      counts[key] = (counts[key] || 0) + 1;
      if (counts[key] > 2) throw new AppError(429, 'TOO_MANY_REQUESTS', 'Thao tác quá nhiều lần, vui lòng thử lại sau.');
    },
  };
  let redeemCalls = 0;
  const loyaltyService = createLoyaltyService({ transaction: noTx, notifier: noopNotifier, repository: () => ({
    async findActiveRedeemTemplate() { redeemCalls += 1; return null; },
  }) });
  const { server, call } = await start({ loyaltyService }, limited);
  const redeem = (token) => call('POST', '/customer/vouchers/redeem', { voucher_id: 3 }, token).then((r) => r.status);
  try {
    assert.deepEqual([await redeem(T.C1), await redeem(T.C1)], [404, 404]);
    assert.equal(await redeem(T.C1), 429);
    assert.equal(redeemCalls, 2, 'lần bị chặn không vào tới service');
    assert.equal(await redeem(T.C2), 404, 'khách khác đếm riêng');
    assert.deepEqual(Object.keys(counts).sort(), ['redeem-points:10', 'redeem-points:20']);
  } finally { server.close(); }
});
