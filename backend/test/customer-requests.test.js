import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { errorHandler } from '../src/shared/middlewares/error-handler.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';
import { vnYmd, addDaysYmd } from '../src/shared/utils/vn-date.js';

const tokens = {
  CUSTOMER_1: 'c1'.repeat(32),
  CUSTOMER_2: 'c2'.repeat(32),
  TECHNICIAN: 'ba'.repeat(32),
};

function createFakeRepository() {
  const customers = new Map([
    ['10', { customer_id: '1', user_id: '10', customer_name: 'Nguyễn Văn A', phone: '0901234567', email: 'c1@hrmss.cyou' }],
    ['20', { customer_id: '2', user_id: '20', customer_name: 'Trần Thị B', phone: '0909999999', email: 'c2@hrmss.cyou' }],
  ]);

  const addresses = new Map([
    ['101', { address_id: '101', customer_id: '1', address_text: '123 Cầu Giấy, Hà Nội', contact_name: 'Nguyễn Văn A', contact_phone: '0901234567', is_default: true }],
    ['201', { address_id: '201', customer_id: '2', address_text: '456 Lê Lợi, TP.HCM', contact_name: 'Trần Thị B', contact_phone: '0909999999', is_default: true }],
  ]);

  const services = new Map([
    ['1', { service_id: '1', category_id: '1', service_name: 'Vệ sinh điều hòa', base_price: '180000.00', is_active: true }],
    ['2', { service_id: '2', category_id: '1', service_name: 'Nạp gas điều hòa', base_price: '280000.00', is_active: false }], // Tạm ngừng
    ['3', { service_id: '3', category_id: '2', service_name: 'Sửa tủ lạnh', base_price: '350000.00', is_active: true, warranty_days: 90 }],
  ]);

  // Hồ sơ tài khoản (user_information): khách 1 chưa nhập SĐT tài khoản, khách 2 đã có.
  const profiles = new Map([
    ['10', { full_name: 'Nguyễn Văn A', phone: null }],
    ['20', { full_name: 'Trần Thị B', phone: '0909999999' }],
  ]);

  const requests = new Map();
  let nextReqId = 1;
  let nextAddrId = 301;

  const pointTxns = [];
  return {
    requests,
    customers,
    pointTxns,
    async insertPointTransaction(t) { pointTxns.push(t); },
    async findCustomerByUserId(userId) { return customers.get(String(userId)) || null; },
    async requestQuotationRevision({ quotationId, requestId, note }) {
      const q = requests.get(String(requestId)).quotations.find((x) => String(x.quotation_id) === String(quotationId));
      if (q && q.quotation_status === 'SENT') { q.quotation_status = 'REVISION_REQUESTED'; q.revision_note = note; }
    },
    async updatePendingRequest(requestId, customerId, fields, visitFields, statuses = ['RECEIVED']) {
      const r = requests.get(String(requestId));
      if (!r || r.customer_id !== String(customerId) || !statuses.includes(r.request_status)) return 0;
      Object.assign(r, fields);
      if (visitFields && r.visits[0]) Object.assign(r.visits[0], visitFields);
      return 1;
    },
    async updateAddress(addressId, customerId, fields) {
      if (fields.is_default) for (const a of addresses.values()) if (a.customer_id === String(customerId)) a.is_default = false;
      const a = addresses.get(String(addressId));
      Object.assign(a, fields);
      return a;
    },
    async deleteAddress(addressId, customerId) {
      const a = addresses.get(String(addressId));
      if (!a || a.customer_id !== String(customerId)) return 0;
      addresses.delete(String(addressId));
      return 1;
    },
    tracking: null,
    async findTrackingRequest(requestId) {
      const request = requests.get(String(requestId));
      if (!request) return null;
      return {
        request_id: request.request_id,
        customer_id: request.customer_id,
        request_status: request.request_status,
        service_latitude: request.service_latitude ?? null,
        service_longitude: request.service_longitude ?? null,
      };
    },
    async findTracking() { return this.tracking; },
    async findLatestTechnicianId() { return '30'; },
    async findOrCreateCustomer(userId) {
      if (!customers.has(String(userId))) {
        const id = String(customers.size + 1);
        customers.set(String(userId), {
          customer_id: id,
          user_id: String(userId),
          customer_name: `Khách hàng #${userId}`,
          phone: '0900000000',
          email: `user${userId}@hrmss.cyou`,
        });
      }
      return customers.get(String(userId));
    },

    async findAddressById(addressId, customerId) {
      const addr = addresses.get(String(addressId));
      if (addr && addr.customer_id === String(customerId)) return addr;
      return null;
    },

    async createAddress(customerId, addressData) {
      const id = String(nextAddrId++);
      const record = { address_id: id, customer_id: String(customerId), ...addressData };
      addresses.set(id, record);
      return record;
    },

    // Hồ sơ tài khoản (user_information) như repository thật: điền SĐT chỉ khi đang trống.
    profiles,
    async findProfileContact(userId) {
      const p = profiles.get(String(userId));
      return p ? { full_name: p.full_name, phone: p.phone } : null;
    },
    async setProfilePhoneIfEmpty(userId, phone) {
      const p = profiles.get(String(userId));
      if (!p || p.phone) return 0;
      p.phone = phone;
      return 1;
    },
    async setCustomerPhoneIfEmpty(customerId, phone) {
      const c = [...customers.values()].find((x) => x.customer_id === String(customerId));
      if (!c || c.phone) return 0;
      c.phone = phone;
      return 1;
    },

    async findActiveServicesByIds(serviceIds) {
      return serviceIds
        .map((id) => services.get(String(id)))
        .filter((s) => s && s.is_active);
    },

    async insertServiceRequest({ request, items, visit, history }) {
      const id = String(nextReqId++);
      const record = {
        request_id: id,
        ...request,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        items: items.map((it, idx) => ({
          request_service_id: String(idx + 1),
          request_id: id,
          ...it,
        })),
        visits: visit ? [{ visit_id: '1', request_id: id, ...visit }] : [],
        quotations: [],
        review: null,
        status_history: history ? [{ history_id: '1', request_id: id, ...history, changed_at: new Date().toISOString() }] : [],
      };
      requests.set(id, record);
      return id;
    },

    async listCustomerRequests({ userId, status, page, limit }) {
      const customerId = customers.get(String(userId))?.customer_id;
      let list = [...requests.values()].filter((r) => r.customer_id === String(customerId));
      if (status === 'ACTIVE') {
        list = list.filter((r) => ['RECEIVED', 'ASSIGNED', 'IN_PROGRESS'].includes(r.request_status));
      } else if (status === 'COMPLETED') {
        list = list.filter((r) => r.request_status === 'COMPLETED');
      } else if (status === 'CANCELLED') {
        list = list.filter((r) => r.request_status.startsWith('CANCELLED'));
      }
      const total = list.length;
      const items = list.slice((page - 1) * limit, page * limit);
      return { items, total };
    },

    async findRequestById(requestId, { customerId } = {}) {
      const found = requests.get(String(requestId));
      if (!found) return null;
      if (customerId && found.customer_id !== String(customerId)) return null;
      return found;
    },

    async cancelRequest({ requestId, customerId, changedBy, reason }) {
      const r = requests.get(String(requestId));
      if (r && r.customer_id === String(customerId)) {
        r.request_status = 'CANCELLED_BY_CUSTOMER';
        r.updated_at = new Date().toISOString();
        if (r.visits[0]) r.visits[0].visit_status = 'CANCELLED';
        r.status_history.push({
          history_id: String(r.status_history.length + 1),
          request_id: String(requestId),
          changed_by: String(changedBy),
          previous_status: 'RECEIVED',
          new_status: 'CANCELLED_BY_CUSTOMER',
          reason,
          changed_at: new Date().toISOString(),
        });
      }
    },

    async findLatestSentQuotation(requestId) {
      const r = requests.get(String(requestId));
      if (!r || !r.quotations) return null;
      return r.quotations.find((q) => q.quotation_status === 'SENT') || null;
    },

    async decideQuotation({ quotationId, requestId, decision, rejectionReason, userId, previousStatus, newStatus, historyReason }) {
      const r = requests.get(String(requestId));
      if (!r) return;
      const q = (r.quotations || []).find((x) => String(x.quotation_id) === String(quotationId));
      if (q) {
        q.quotation_status = decision;
        q.customer_decision = decision;
        q.decided_at = new Date().toISOString();
        q.rejection_reason = rejectionReason;
      }
      r.request_status = newStatus;
      r.status_history.push({
        history_id: String(r.status_history.length + 1),
        request_id: String(requestId),
        changed_by: String(userId),
        previous_status: previousStatus,
        new_status: newStatus,
        reason: historyReason,
        changed_at: new Date().toISOString(),
      });
    },

    async findReviewByRequestId(requestId) {
      const r = requests.get(String(requestId));
      return r?.review || null;
    },

    async insertReview({ requestId, customerId, rating, reviewText, punctualityRating, attitudeRating, expertiseRating }) {
      const r = requests.get(String(requestId));
      const review = {
        review_id: '1',
        request_id: String(requestId),
        customer_id: String(customerId),
        rating,
        review_text: reviewText,
        punctuality_rating: punctualityRating,
        attitude_rating: attitudeRating,
        expertise_rating: expertiseRating,
        created_at: new Date().toISOString(),
      };
      if (r) r.review = review;
      return review;
    },
  };
}

async function startServer(customerRequestsService) {
  const accounts = {
    [tokens.CUSTOMER_1]: { user_id: '10', username: 'customer01', role: { role_code: 'CUSTOMER' } },
    [tokens.CUSTOMER_2]: { user_id: '20', username: 'customer02', role: { role_code: 'CUSTOMER' } },
    [tokens.TECHNICIAN]: { user_id: '30', username: 'tech01', role: { role_code: 'TECHNICIAN' } },
  };

  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };

  const server = createApp({ sessionService, customerRequestsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/customer/requests`;

  async function request(path, { method = 'GET', token = tokens.CUSTOMER_1, body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  return { server, request };
}

function setup({ dispatch = noopDispatch } = {}) {
  const fakeRepo = createFakeRepository();
  const service = createCustomerRequestsService({ dispatch,
    transaction: async (work) => work({}),
    repository: () => fakeRepo,
    notifier: noopNotifier,
    billing: () => ({ async bookingPricing() { return { amounts: null, voucher: null, pricing_pending: true }; }, async consumeWalletVoucher() {}, async releaseWalletVoucher() { return false; } }),
  });
  return { fakeRepo, service };
}

test('Customer requests: Chặn truy cập khi chưa đăng nhập hoặc sai vai trò', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    const anon = await request('', { token: null });
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'UNAUTHENTICATED');

    const techForbidden = await request('', { token: tokens.TECHNICIAN });
    assert.equal(techForbidden.status, 403);
    assert.equal(techForbidden.body.code, 'FORBIDDEN');
  } finally {
    server.close();
  }
});

test('Customer requests: Tạo đơn sửa chữa thành công (hỗ trợ cả ID số và slug Mobile vs-ml-1), snapshot địa chỉ & giá dịch vụ', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    const res = await request('', {
      method: 'POST',
      body: {
        service_address_id: '101',
        problem_description: 'Điều hòa chảy nước ở cục lạnh <script>alert(1)</script>',
        preferred_time: '2099-11-06T09:00:00.000Z',
        items: [{ service_id: 'vs-ml-1', notes: 'Máy ở tầng 2' }],
      },
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.code, 'REQUEST_CREATED');
    const data = res.body.data.request;
    assert.equal(data.request_id, 1);
    assert.ok(data.request_code.startsWith('REQ-'));
    assert.equal(data.request_status, 'RECEIVED');
    assert.equal(data.status_label, 'Chờ tiếp nhận');
    assert.equal(data.address.address_text, '123 Cầu Giấy, Hà Nội');
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].service_name, 'Vệ sinh điều hòa');
    assert.equal(data.items[0].selected_price, '180000.00');
    // Kiểm chứng bảo mật: Đã khử sạch mã độc XSS
    assert.ok(!data.problem_description.includes('<script>'));
    assert.ok(data.visits.length > 0);
    assert.equal(data.visits[0].visit_number, 1);
  } finally {
    server.close();
  }
});

test('Customer requests: Gộp dòng trùng dịch vụ thành số lượng, lưu khung giờ & thông tin đặt lịch của app', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    // App cũ gửi lặp dòng theo số lượng; app mới gửi qty. Cùng dịch vụ 1 -> 1 dòng quantity = 3.
    const res = await request('', {
      method: 'POST',
      body: {
        service_address_id: '101',
        preferred_time: '2099-11-10T01:00:00.000Z',
        preferred_time_end: '2099-11-10T03:00:00.000Z',
        site_condition: 'chung-cu',
        // App bản cũ còn gửi device_id: bỏ qua, không lưu (đã bỏ bảng customer_device).
        device_id: '7',
        preferred_payment_method: 'VNPAY',
        preferred_technician_code: 'TECH-01',
        items: [{ service_id: '1', qty: 2 }, { service_id: 'vs-ml-1' }, { service_id: '3', quantity: 1 }],
      },
    });
    assert.equal(res.status, 201);
    const data = res.body.data.request;
    assert.equal(data.items.length, 2);
    const line1 = data.items.find((it) => it.service_id === 1);
    assert.equal(line1.quantity, 3);
    assert.equal(data.item_count, 4);
    // 180.000 × 3 + 350.000 × 1
    assert.equal(data.total_estimated_price, '890000.00');
    assert.equal(data.preferred_time_end, '2099-11-10T03:00:00.000Z');
    assert.equal(data.visits[0].scheduled_end, '2099-11-10T03:00:00.000Z');
    assert.equal(data.site_condition, 'chung-cu');
    assert.equal('device_id' in data, false);
    assert.equal(data.preferred_payment_method, 'VNPAY');
    assert.equal(data.preferred_technician_code, 'TECH-01');
    // Khách 0 điểm -> hạng member; bảo hành theo dịch vụ: vệ sinh (không bảo hành) + sửa tủ lạnh 90 ngày -> 90.
    assert.equal(data.customer_tier_code, 'member');
    assert.equal(data.warranty_days, 90);
  } finally {
    server.close();
  }
});

test('Customer requests: số ngày bảo hành theo dịch vụ, không theo hạng; dịch vụ không có bảo hành -> null', async () => {
  const { fakeRepo, service } = setup();
  fakeRepo.customers.get('10').lifetime_points = 650;
  const { server, request } = await startServer(service);
  try {
    const res = await request('', { method: 'POST', body: { service_address_id: '101', items: [{ service_id: '1' }] } });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.request.customer_tier_code, 'gold');
    assert.equal(res.body.data.request.warranty_days, null, 'vệ sinh điều hòa không có bảo hành');
  } finally {
    server.close();
  }
});

test('Customer requests: Chặn khung giờ sai, số lượng vượt mức và giá trị lạ', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  const base = { service_address_id: '101', items: [{ service_id: '1' }] };
  try {
    const endBeforeStart = await request('', {
      method: 'POST',
      body: { ...base, preferred_time: '2099-11-10T03:00:00.000Z', preferred_time_end: '2099-11-10T01:00:00.000Z' },
    });
    assert.equal(endBeforeStart.status, 400);
    assert.equal(endBeforeStart.body.code, 'VALIDATION_ERROR');

    const endWithoutStart = await request('', { method: 'POST', body: { ...base, preferred_time_end: '2099-11-10T03:00:00.000Z' } });
    assert.equal(endWithoutStart.status, 400);

    // Giờ hẹn đã qua (app lệch múi giờ máy) -> 400 ngay, không tạo đơn rồi để scheduler tự hủy.
    const past = await request('', { method: 'POST', body: { ...base, preferred_time: new Date(Date.now() - 60e3).toISOString() } });
    assert.equal(past.status, 400);
    assert.equal(past.body.errors[0].field, 'preferred_time');

    // Mỗi dòng hợp lệ (15 + 10) nhưng cộng dồn 25 > 20.
    const mergedTooMany = await request('', {
      method: 'POST',
      body: { service_address_id: '101', items: [{ service_id: '1', qty: 15 }, { service_id: 'vs-ml-1', qty: 10 }] },
    });
    assert.equal(mergedTooMany.status, 400);
    assert.equal(mergedTooMany.body.code, 'VALIDATION_ERROR');

    const lineTooMany = await request('', { method: 'POST', body: { service_address_id: '101', items: [{ service_id: '1', qty: 21 }] } });
    assert.equal(lineTooMany.status, 400);

    const badSite = await request('', { method: 'POST', body: { ...base, site_condition: 'lau-dai' } });
    assert.equal(badSite.status, 400);
    const badPay = await request('', { method: 'POST', body: { ...base, preferred_payment_method: 'BITCOIN' } });
    assert.equal(badPay.status, 400);
    const badTechCode = await request('', { method: 'POST', body: { ...base, preferred_technician_code: '<b>x</b>' } });
    assert.equal(badTechCode.status, 400);
  } finally {
    server.close();
  }
});

test('Customer requests: Bẫy dữ liệu đầu vào & Bẫy dịch vụ tạm ngừng', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    // Không chọn địa chỉ
    const noAddr = await request('', { method: 'POST', body: { items: [{ service_id: '1' }] } });
    assert.equal(noAddr.status, 400);
    assert.equal(noAddr.body.code, 'VALIDATION_ERROR');

    // Dịch vụ số 2 đang bị tạm ngừng kinh doanh
    const inactiveService = await request('', {
      method: 'POST',
      body: { service_address_id: '101', items: [{ service_id: '2' }] },
    });
    assert.equal(inactiveService.status, 400);
    assert.equal(inactiveService.body.code, 'INVALID_SERVICE');

    // Chọn địa chỉ của khách hàng khác (IDOR)
    const foreignAddr = await request('', {
      method: 'POST',
      body: { service_address_id: '201', items: [{ service_id: '1' }] },
    });
    assert.equal(foreignAddr.status, 404);
    assert.equal(foreignAddr.body.code, 'ADDRESS_NOT_FOUND');
  } finally {
    server.close();
  }
});

test('Customer requests: Phòng vệ chống BOLA / IDOR (Không cho xem đơn khách khác)', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    // Khách 1 tạo đơn số 1
    await request('', {
      method: 'POST',
      token: tokens.CUSTOMER_1,
      body: { service_address_id: '101', items: [{ service_id: '1' }] },
    });

    // Khách 1 xem đơn của chính mình -> 200 OK
    const ownReq = await request('/1', { token: tokens.CUSTOMER_1 });
    assert.equal(ownReq.status, 200);
    assert.equal(ownReq.body.code, 'REQUEST_DETAIL_RETRIEVED');

    // Khách 2 cố tình xem đơn của Khách 1 -> 403 FORBIDDEN (Chặn đứng IDOR!)
    const hackReq = await request('/1', { token: tokens.CUSTOMER_2 });
    assert.equal(hackReq.status, 404);
    assert.equal(hackReq.body.code, 'REQUEST_NOT_FOUND');
  } finally {
    server.close();
  }
});

test('Customer requests: Khách hàng hủy đơn khi đang chờ tiếp nhận', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  try {
    await request('', {
      method: 'POST',
      token: tokens.CUSTOMER_1,
      body: { service_address_id: '101', items: [{ service_id: '1' }] },
    });

    // Hủy đơn thành công kèm lý do
    const cancelRes = await request('/1/cancel', {
      method: 'PATCH',
      token: tokens.CUSTOMER_1,
      body: { reason: 'Tôi bận đột xuất muốn hẹn hôm khác' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.code, 'REQUEST_CANCELLED');
    assert.equal(cancelRes.body.data.request.request_status, 'CANCELLED_BY_CUSTOMER');

    // Đơn đã hủy không thể hủy lại
    const doubleCancel = await request('/1/cancel', {
      method: 'PATCH',
      token: tokens.CUSTOMER_1,
      body: { reason: 'Hủy tiếp' },
    });
    assert.equal(doubleCancel.status, 409);
    assert.equal(doubleCancel.body.code, 'CANNOT_CANCEL');
  } finally {
    server.close();
  }
});

test('Customer requests: Khách hàng duyệt báo giá & gửi đánh giá dịch vụ sau hoàn thành', async () => {
  const { fakeRepo, service } = setup();
  const { server, request } = await startServer(service);
  try {
    await request('', {
      method: 'POST',
      token: tokens.CUSTOMER_1,
      body: { service_address_id: '101', items: [{ service_id: '1' }] },
    });

    // Giả lập thợ gửi báo giá SENT cho đơn 1
    const r = fakeRepo.requests.get('1');
    r.request_status = 'DIAGNOSED_PENDING_QUOTATION';
    r.quotations.push({
      quotation_id: '501',
      quotation_code: 'QT-501',
      quotation_type: 'INITIAL',
      quotation_status: 'SENT',
      total_amount: '430000.00',
      items: [{ quotation_item_id: '1', item_type: 'SERVICE', description_snapshot: 'Vệ sinh điều hòa', quantity: 1, unit_price: '430000.00' }],
    });

    // Khách 2 cố duyệt báo giá của Khách 1 -> 403
    const idorDecide = await request('/1/quotation-decision', {
      method: 'POST',
      token: tokens.CUSTOMER_2,
      body: { decision: 'APPROVED' },
    });
    assert.equal(idorDecide.status, 404);

    // Khách 1 duyệt báo giá -> Chuyển sang READY_FOR_REPAIR
    const approveRes = await request('/1/quotation-decision', {
      method: 'POST',
      token: tokens.CUSTOMER_1,
      body: { decision: 'APPROVED' },
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.body.code, 'QUOTATION_DECIDED');
    assert.equal(approveRes.body.data.request.request_status, 'READY_FOR_REPAIR');
    assert.equal(approveRes.body.data.request.quotations[0].quotation_status, 'APPROVED');

    // Chưa COMPLETED thì chưa được đánh giá
    const earlyReview = await request('/1/review', {
      method: 'POST',
      token: tokens.CUSTOMER_1,
      body: { rating: 5, review_text: 'Thợ rất nhiệt tình' },
    });
    assert.equal(earlyReview.status, 409);

    // Chuyển đơn sang COMPLETED rồi gửi đánh giá 5 sao
    r.request_status = 'COMPLETED';
    const reviewRes = await request('/1/review', {
      method: 'POST',
      token: tokens.CUSTOMER_1,
      body: {
        rating: 5,
        review_text: 'Thợ làm sạch sẽ, đúng giờ <script>evil()</script>',
        punctuality_rating: 5,
        attitude_rating: 5,
        expertise_rating: 5,
      },
    });
    assert.equal(reviewRes.status, 201);
    assert.equal(reviewRes.body.code, 'REVIEW_SUBMITTED');
    assert.equal(reviewRes.body.data.request.review.rating, 5);
    assert.ok(!reviewRes.body.data.request.review.review_text.includes('<script>'));
    // Đánh giá được +20 điểm, ghi vào sổ điểm đúng đơn.
    assert.equal(fakeRepo.pointTxns.length, 1);
    assert.deepEqual(
      [fakeRepo.pointTxns[0].reason_type, fakeRepo.pointTxns[0].points_delta, String(fakeRepo.pointTxns[0].request_id)],
      ['REVIEW', 20, '1'],
    );
  } finally {
    server.close();
  }
});

test('Customer requests: Yêu cầu báo giá lại giữ trạng thái đơn, báo giá chuyển REVISION_REQUESTED', async () => {
  const { fakeRepo, service } = setup();
  const { server, request } = await startServer(service);
  try {
    await request('', { method: 'POST', body: { service_address_id: '101', items: [{ service_id: '1' }] } });
    const r = fakeRepo.requests.get('1');
    r.request_status = 'DIAGNOSED_PENDING_QUOTATION';
    r.quotations.push({ quotation_id: '501', quotation_code: 'QT-501', quotation_type: 'SUPPLEMENTAL', quotation_status: 'SENT', total_amount: '500000.00', items: [] });
    const res = await request('/1/quotation-decision', { method: 'POST', body: { decision: 'REVISE', rejection_reason: 'Giá vật tư cao quá' } });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.request.request_status, 'DIAGNOSED_PENDING_QUOTATION');
    assert.equal(r.quotations[0].quotation_status, 'REVISION_REQUESTED');
    assert.equal(r.quotations[0].revision_note, 'Giá vật tư cao quá');
    // Không còn báo giá SENT -> quyết định tiếp phải chờ báo giá mới
    assert.equal((await request('/1/quotation-decision', { method: 'POST', body: { decision: 'APPROVED' } })).body.code, 'NO_PENDING_QUOTATION');
  } finally { server.close(); }
});

test('Customer requests: từ chối báo giá tại chỗ (phí kiểm tra 0đ) -> hủy đơn, lịch sử không ghi sai "thợ chưa đến nhà"', async () => {
  const { fakeRepo, service } = setup();
  const { server, request } = await startServer(service);
  try {
    await request('', { method: 'POST', body: { service_address_id: '101', items: [{ service_id: '1' }] } });
    const r = fakeRepo.requests.get('1');
    r.request_status = 'DIAGNOSED_PENDING_QUOTATION';
    r.quotations.push({ quotation_id: '502', quotation_code: 'QT-502', quotation_type: 'SUPPLEMENTAL', quotation_status: 'SENT', total_amount: '160000.00', items: [] });
    const res = await request('/1/quotation-decision', { method: 'POST', body: { decision: 'REJECTED', rejection_reason: 'Chỉ làm phần đã đặt' } });
    assert.equal(res.status, 200);
    assert.equal(r.request_status, 'CANCELLED_BY_CUSTOMER');
    const reason = r.status_history.at(-1).reason;
    assert.match(reason, /Thợ đã đến kiểm tra/);
    assert.doesNotMatch(reason, /chưa đến nhà/);
  } finally { server.close(); }
});

test('Customer requests: Sửa đơn khi còn chờ (giữ độ dài khung giờ), chặn khi đã có thợ và chặn đơn người khác', async () => {
  const { fakeRepo, service } = setup();
  const { server, request } = await startServer(service);
  // Giờ hẹn tương đối (cách hiện tại vài ngày) để luật "còn ≤ 1 giờ thì không sửa" không làm test hỏng theo ngày chạy.
  const at = (hours) => new Date(Math.floor(Date.now() / 3600e3) * 3600e3 + hours * 3600e3).toISOString();
  try {
    await request('', {
      method: 'POST',
      body: { service_address_id: '101', preferred_time: at(48), preferred_time_end: at(50), items: [{ service_id: '1' }] },
    });
    const moved = await request('/1', { method: 'PATCH', body: { preferred_time: at(78), site_condition: 'van-phong', problem_description: 'Máy kêu to <script>x()</script>' } });
    assert.equal(moved.status, 200);
    const d = moved.body.data.request;
    assert.equal(d.preferred_time, at(78));
    assert.equal(d.preferred_time_end, at(80));
    assert.equal(d.visits[0].scheduled_start, at(78));
    assert.equal(d.site_condition, 'van-phong');
    assert.ok(!d.problem_description.includes('<script>'));
    assert.equal((await request('/1', { method: 'PATCH', body: {} })).status, 400);
    assert.equal((await request('/1', { method: 'PATCH', body: { request_status: 'COMPLETED' } })).status, 400);
    assert.equal((await request('/1', { method: 'PATCH', body: { preferred_time_end: at(77) } })).status, 400);
    assert.equal((await request('/1', { method: 'PATCH', token: tokens.CUSTOMER_2, body: { site_condition: 'nha-pho' } })).status, 404);
    // Giờ mới phải cách hiện tại hơn 1 giờ.
    assert.equal((await request('/1', { method: 'PATCH', body: { preferred_time: new Date(Date.now() + 30 * 60e3).toISOString() } })).status, 400);
    // Thợ đang làm / đã xong: không sửa được.
    fakeRepo.requests.get('1').request_status = 'IN_PROGRESS';
    assert.equal((await request('/1', { method: 'PATCH', body: { site_condition: 'nha-pho' } })).body.code, 'CANNOT_EDIT');
    // Còn ≤ 1 giờ tới giờ hẹn: không sửa gì nữa.
    Object.assign(fakeRepo.requests.get('1'), { request_status: 'RECEIVED', preferred_time: new Date(Date.now() + 40 * 60e3) });
    assert.equal((await request('/1', { method: 'PATCH', body: { site_condition: 'nha-pho' } })).body.code, 'EDIT_TOO_LATE');
  } finally { server.close(); }
});

test('Customer requests: Đổi lịch khi đã có thợ: thợ chưa xuất phát thì đổi được và báo phân lại; thợ đã xuất phát / đổi thợ chỉ định thì chặn', async () => {
  const calls = [];
  let job = { assignment_id: 7, technician_id: 30, travel_started_at: null, visit: { visit_status: 'SCHEDULED' } };
  let kept = true;
  const dispatch = () => ({
    async autoAssign() { return { assigned: false, opened_to_market: false }; },
    async activeAssignment() { return job; },
    async afterReschedule(id, { timeText }) { calls.push([String(id), timeText]); return { kept, reassigned: !kept }; },
  });
  const { fakeRepo, service } = setup({ dispatch });
  const { server, request } = await startServer(service);
  const at = (hours) => new Date(Math.floor(Date.now() / 3600e3) * 3600e3 + hours * 3600e3).toISOString();
  try {
    await request('', { method: 'POST', body: { service_address_id: '101', preferred_time: at(48), preferred_time_end: at(50), items: [{ service_id: '1' }] } });
    fakeRepo.requests.get('1').request_status = 'ASSIGNED';

    // Chỉ sửa ghi chú: không gọi phân lại.
    assert.equal((await request('/1', { method: 'PATCH', body: { problem_description: 'Thêm: máy chảy nước' } })).status, 200);
    assert.equal(calls.length, 0);

    // Đổi giờ, thợ rảnh ở giờ mới -> giữ thợ.
    const keep = await request('/1', { method: 'PATCH', body: { preferred_time: at(72) } });
    assert.equal(keep.status, 200);
    assert.equal(keep.body.data.technician_kept, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0][1], /^\d{2}:\d{2} \d{2}\/\d{2}\/\d{4}$/, 'giờ mới theo giờ Việt Nam trong thông báo');

    // Đổi giờ, thợ trùng lịch -> phân lại thợ.
    kept = false;
    const moved = await request('/1', { method: 'PATCH', body: { preferred_time: at(96) } });
    assert.equal(moved.body.data.technician_kept, false);
    assert.equal(moved.body.data.reassigned, true);

    // Đã có thợ thì không đổi thợ chỉ định; thợ đã xuất phát thì không sửa được.
    assert.equal((await request('/1', { method: 'PATCH', body: { preferred_technician_code: 'TECH02' } })).body.code, 'CANNOT_EDIT');
    job = { ...job, travel_started_at: new Date() };
    assert.equal((await request('/1', { method: 'PATCH', body: { preferred_time: at(100) } })).body.code, 'CANNOT_EDIT');
  } finally { server.close(); }
});

test('Customer requests: Theo dõi thợ: chỉ lộ vị trí khi đang đến, SĐT thợ khi còn phục vụ, % hài lòng từ đánh giá', async () => {
  const { fakeRepo, service } = setup();
  const { server, request } = await startServer(service);
  try {
    await request('', { method: 'POST', body: { service_address_id: '101', items: [{ service_id: '1' }] } });
    const none = await request('/1/tracking');
    assert.equal(none.status, 200);
    assert.equal(none.body.data.technician, null);
    assert.equal('customer_qr_code' in none.body.data, false);

    const now = new Date();
    fakeRepo.tracking = {
      assignment: { technician_id: '30', assignment_status: 'ACTIVE', assigned_at: now, travel_started_at: now, arrived_at: null },
      profile: { full_name: 'Thợ Mẫu', phone: '0912000000', ava_storage_reference: 'javascript:alert(1)' },
      location: { location_sharing_enabled: true, latitude: '21.0300000', longitude: '105.7800000', location_accuracy: '12.00', location_recorded_at: now, location_session_expires_at: new Date(Date.now() + 3600e3) },
      progress: [{ progress_percent: 40, note: 'Đang làm', recorded_at: now }],
      rating: { avg: '4.666', count: '3', five_star: '2' },
    };
    const onway = (await request('/1/tracking')).body.data;
    assert.equal(onway.journey.on_the_way, true);
    assert.deepEqual([onway.location.latitude, onway.location.longitude], [21.03, 105.78]);
    assert.equal(onway.technician.phone, '0912000000');
    assert.equal(onway.technician.avatar_url, null, 'không trả URL avatar không an toàn');
    // Avatar upload lên server (storage key) đổi thành URL xem ảnh; link http(s) cũ trả nguyên.
    fakeRepo.tracking.profile.ava_storage_reference = 'avatars/30/0f8fad5b-d9cb-469f-a165-70867728950e.webp';
    assert.equal((await request('/1/tracking')).body.data.technician.avatar_url,
      '/api/v1/media/avatars/30/0f8fad5b-d9cb-469f-a165-70867728950e.webp');
    fakeRepo.tracking.profile.ava_storage_reference = 'https://cdn.example.test/a.png';
    assert.equal((await request('/1/tracking')).body.data.technician.avatar_url, 'https://cdn.example.test/a.png');
    assert.equal(onway.technician.rating_average, 4.7);
    assert.equal(onway.technician.rating_count, 3);
    assert.equal(onway.technician.satisfaction_percent, 67, '2/3 đánh giá 5 sao');
    assert.equal('reputation_score' in onway.technician, false);
    fakeRepo.tracking.rating = { avg: null, count: '0', five_star: '0' };
    assert.equal((await request('/1/tracking')).body.data.technician.satisfaction_percent, null, 'chưa có đánh giá');
    fakeRepo.tracking.rating = { avg: '4.666', count: '3', five_star: '2' };

    fakeRepo.tracking.assignment.arrived_at = now;
    assert.equal((await request('/1/tracking')).body.data.location, null, 'đến nơi rồi thì không trả vị trí');
    fakeRepo.tracking.assignment.assignment_status = 'ENDED';
    assert.equal((await request('/1/tracking')).body.data.technician.phone, null, 'thợ bị đổi/hủy (không có completed_at) thì ẩn SĐT');

    // Thợ vừa nộp biên bản hoàn thành (assignment ENDED + có completed_at), đơn đang chờ thanh toán -> vẫn trả SĐT thợ.
    fakeRepo.tracking.assignment.completed_at = now;
    fakeRepo.requests.get('1').request_status = 'PENDING_PAYMENT';
    assert.equal((await request('/1/tracking')).body.data.technician.phone, '0912000000', 'đơn PENDING_PAYMENT vẫn gọi được thợ');
    fakeRepo.requests.get('1').request_status = 'PARTIALLY_PAID_RECEIVABLE';
    assert.equal((await request('/1/tracking')).body.data.technician.phone, '0912000000', 'đơn trả một phần vẫn gọi được thợ');
    fakeRepo.requests.get('1').request_status = 'READY_FOR_ACCEPTANCE';
    assert.equal((await request('/1/tracking')).body.data.technician.phone, '0912000000', 'đơn chờ nghiệm thu vẫn gọi được thợ');
    // Đơn đã đóng hoàn tất -> ẩn SĐT thợ.
    fakeRepo.requests.get('1').request_status = 'COMPLETED';
    assert.equal((await request('/1/tracking')).body.data.technician.phone, null, 'đơn COMPLETED phải ẩn SĐT thợ');
    assert.equal((await request('/1/tracking', { token: tokens.CUSTOMER_2 })).status, 404);
  } finally { server.close(); }
});

test('Customer addresses: Sửa / xóa địa chỉ của mình; địa chỉ người khác trả 404', async () => {
  const { service } = setup();
  const { server } = await startServer(service);
  const base = `http://127.0.0.1:${server.address().port}/api/v1/customer/addresses`;
  const call = async (method, path, body, token = tokens.CUSTOMER_1) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  try {
    const upd = await call('PATCH', '/101', { contact_name: 'Nguyễn Văn A2', contact_phone: '0987654321' });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.data.address.contact_name, 'Nguyễn Văn A2');
    assert.equal((await call('PATCH', '/101', { contact_phone: '123' })).status, 400);
    assert.equal((await call('PATCH', '/101', { customer_id: '2' })).status, 400);
    assert.equal((await call('PATCH', '/201', { contact_name: 'Hack' })).body.code, 'ADDRESS_NOT_FOUND');
    assert.equal((await call('DELETE', '/201')).body.code, 'ADDRESS_NOT_FOUND');
    const del = await call('DELETE', '/101');
    assert.equal(del.status, 200);
    assert.equal((await call('DELETE', '/101')).status, 404);
  } finally { server.close(); }
});

test('Sổ địa chỉ: SĐT tài khoản còn trống thì lấy SĐT địa chỉ của chính khách (cùng tên); không lấy SĐT người nhà, không ghi đè', async () => {
  const { service, fakeRepo } = setup();
  const { server } = await startServer(service);
  const base = `http://127.0.0.1:${server.address().port}/api/v1/customer/addresses`;
  const call = async (method, path, body, token = tokens.CUSTOMER_1) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const newAddr = (contact_name, contact_phone) => ({ address_text: 'Số 12 ngõ 45 Trần Duy Hưng', ward_code: 166, contact_name, contact_phone });
  try {
    // Đặt hộ người nhà (tên khác): không lấy SĐT người nhà làm SĐT tài khoản.
    assert.equal((await call('POST', '', newAddr('Lê Văn Bố', '0911111111'))).status, 201);
    assert.equal(fakeRepo.profiles.get('10').phone, null);
    // Địa chỉ của chính khách (cùng tên, khác hoa/thường & khoảng trắng): điền SĐT tài khoản đang trống.
    assert.equal((await call('POST', '', newAddr('  nguyễn  văn A ', '0356129119'))).status, 201);
    assert.equal(fakeRepo.profiles.get('10').phone, '0356129119');
    // Đã có SĐT tài khoản: thêm / sửa địa chỉ không ghi đè.
    assert.equal((await call('PATCH', '/101', { contact_phone: '0987654321' })).status, 200);
    assert.equal(fakeRepo.profiles.get('10').phone, '0356129119');
    assert.equal((await call('POST', '', newAddr('Trần Thị B', '0977777777'), tokens.CUSTOMER_2)).status, 201);
    assert.equal(fakeRepo.profiles.get('20').phone, '0909999999');
  } finally { server.close(); }
});

test('Sổ địa chỉ: sửa địa chỉ của chính khách cũng điền SĐT tài khoản đang trống', async () => {
  const { service, fakeRepo } = setup();
  const { server } = await startServer(service);
  const base = `http://127.0.0.1:${server.address().port}/api/v1/customer/addresses`;
  try {
    const r = await fetch(`${base}/101`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${tokens.CUSTOMER_1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contact_phone: '0356129119' }),
    });
    assert.equal(r.status, 200);
    // Địa chỉ 101 đứng tên "Nguyễn Văn A" = tên tài khoản -> lấy SĐT vừa sửa.
    assert.equal(fakeRepo.profiles.get('10').phone, '0356129119');
  } finally { server.close(); }
});

test('Hạng thành viên theo điểm trọn đời khớp mốc của app (0/200/500/1000)', async () => {
  const { tierForPoints, LOYALTY_TIERS } = await import('../src/shared/constants/loyalty.js');
  const cases = [[-5, 'member'], [null, 'member'], [0, 'member'], [199, 'member'], [200, 'silver'], [499, 'silver'],
    [500, 'gold'], [999, 'gold'], [1000, 'diamond'], [99999, 'diamond']];
  for (const [points, code] of cases) assert.equal(tierForPoints(points).tier_code, code, `điểm ${points}`);
  // warranty_days của hạng = số ngày giai đoạn 2 "hỗ trợ thành viên" (bảo hành 2 giai đoạn 26/11/2026: 30 / 60 / 90 / 120).
  assert.deepEqual(LOYALTY_TIERS.map((t) => [t.warranty_days, t.part_discount_percent]), [[30, 0], [60, 0], [90, 5], [120, 10]]);
});

// ---- Thao tác cùng lúc (race condition). Kiểm thử thật với 2 kết nối PostgreSQL: scratch race_realdb.mjs ----

test('Chống bấm "Đặt" 2 lần: đơn y hệt trong 2 phút -> 409 DUPLICATE_REQUEST; khác giờ hẹn vẫn đặt được', async () => {
  const { fakeRepo, service } = setup();
  const locked = [];
  fakeRepo.lockCustomer = async (customerId) => { locked.push(String(customerId)); };
  fakeRepo.findRecentPendingRequests = async (customerId) => [...fakeRepo.requests.values()]
    .filter((r) => r.customer_id === String(customerId) && ['RECEIVED', 'ASSIGNED'].includes(r.request_status));
  const { server, request } = await startServer(service);
  // Giờ hẹn phải ở tương lai (đặt từ app): lấy ngày tính từ hôm nay, không viết cứng ngày.
  const day = (n) => addDaysYmd(vnYmd(), n);
  const at = `${day(3)}T09:00:00.000Z`;
  const body = { service_address_id: '101', preferred_time: at, items: [{ service_id: '1' }, { service_id: '3' }] };
  try {
    assert.equal((await request('', { method: 'POST', body })).status, 201);
    // Cùng dịch vụ (khác thứ tự) + cùng giờ (DB làm tròn mili-giây) + cùng địa chỉ = bấm lại.
    const again = await request('', { method: 'POST', body: { ...body, preferred_time: at.replace('.000Z', '.400Z'), items: [{ service_id: '3' }, { service_id: '1' }] } });
    assert.deepEqual([again.status, again.body.code], [409, 'DUPLICATE_REQUEST']);
    assert.equal(again.body.errors?.[0]?.message ?? again.body.details?.[0]?.message, '1', 'trả về id đơn đã tạo để app mở lại');
    // Đơn đầu đã được hệ thống tự gán thợ ngay (ASSIGNED) -> bấm lại vẫn bị chặn.
    fakeRepo.requests.get('1').request_status = 'ASSIGNED';
    assert.equal((await request('', { method: 'POST', body })).body.code, 'DUPLICATE_REQUEST');
    // Khác giờ hẹn / khác dịch vụ = đơn mới hợp lệ.
    assert.equal((await request('', { method: 'POST', body: { ...body, preferred_time: `${day(4)}T09:00:00.000Z` } })).status, 201);
    assert.equal((await request('', { method: 'POST', body: { ...body, items: [{ service_id: '1' }] } })).status, 201);
    assert.equal(fakeRepo.requests.size, 3);
    assert.ok(locked.length >= 4 && locked.every((id) => id === '1'), 'mỗi lần đặt đều khóa hồ sơ khách trước khi kiểm tra trùng');
  } finally {
    server.close();
  }
});

test('Khách hủy đơn: khóa dòng đơn TRƯỚC khi đọc trạng thái (chạy lần lượt với thợ nhận đơn)', async () => {
  const { fakeRepo, service } = setup();
  const calls = [];
  const findRequestById = fakeRepo.findRequestById.bind(fakeRepo);
  fakeRepo.lockRequest = async (id) => { calls.push(`lock:${id}`); };
  fakeRepo.findRequestById = async (id, opts) => { calls.push(`read:${id}`); return findRequestById(id, opts); };
  const { server, request } = await startServer(service);
  try {
    await request('', { method: 'POST', body: { service_address_id: '101', items: [{ service_id: '1' }] } });
    calls.length = 0;
    assert.equal((await request('/1/cancel', { method: 'PATCH', body: { reason: 'Bận đột xuất' } })).status, 200);
    assert.deepEqual(calls.slice(0, 2), ['lock:1', 'read:1'], 'hủy: khóa rồi mới đọc');
  } finally {
    server.close();
  }
});

test('Deadlock / xung đột ghi đồng thời của PostgreSQL -> 409 CONCURRENT_UPDATE (không phải 500)', () => {
  for (const code of ['40P01', '40001', '55P03']) {
    let sent;
    const res = { headersSent: false, status(s) { this.statusCode = s; return this; }, json(b) { sent = b; return this; }, setHeader() {}, set() { return this; } };
    errorHandler(Object.assign(new Error('deadlock detected'), { parent: { code } }), { requestId: 't' }, res, () => {});
    assert.equal(res.statusCode, 409, code);
    assert.equal(sent.code, 'CONCURRENT_UPDATE', code);
    assert.ok(!JSON.stringify(sent).includes('deadlock'), 'không lộ thông báo gốc của DB');
  }
});
