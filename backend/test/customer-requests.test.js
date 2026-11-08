import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';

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
    ['3', { service_id: '3', category_id: '2', service_name: 'Sửa tủ lạnh', base_price: '350000.00', is_active: true }],
  ]);

  const devices = new Map([
    ['7', { device_id: '7', customer_id: '1', category_id: '1', is_active: true }],
    ['8', { device_id: '8', customer_id: '2', category_id: '1', is_active: true }],
  ]);
  const tiers = [
    { tier_code: 'member', min_lifetime_points: 0, warranty_days: 60, part_discount_percent: '0.00' },
    { tier_code: 'gold', min_lifetime_points: 500, warranty_days: 90, part_discount_percent: '5.00' },
  ];

  const requests = new Map();
  let nextReqId = 1;
  let nextAddrId = 301;

  return {
    requests,
    customers,
    async findDeviceById(deviceId, customerId) {
      const d = devices.get(String(deviceId));
      return d && d.is_active && d.customer_id === String(customerId) ? d : null;
    },
    async findTierForPoints(points) {
      return [...tiers].reverse().find((t) => t.min_lifetime_points <= points) || null;
    },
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

    async listCustomerRequests({ customerId, status, page, limit }) {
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

function setup() {
  const fakeRepo = createFakeRepository();
  const service = createCustomerRequestsService({
    transaction: async (work) => work({}),
    repository: () => fakeRepo,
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
        preferred_time: '2026-11-06T09:00:00.000Z',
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
        preferred_time: '2026-11-10T01:00:00.000Z',
        preferred_time_end: '2026-11-10T03:00:00.000Z',
        site_condition: 'chung-cu',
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
    assert.equal(data.preferred_time_end, '2026-11-10T03:00:00.000Z');
    assert.equal(data.visits[0].scheduled_end, '2026-11-10T03:00:00.000Z');
    assert.equal(data.site_condition, 'chung-cu');
    assert.equal(data.device_id, 7);
    assert.equal(data.preferred_payment_method, 'VNPAY');
    assert.equal(data.preferred_technician_code, 'TECH-01');
    // Khách 0 điểm -> hạng member, bảo hành 60 ngày.
    assert.equal(data.customer_tier_code, 'member');
    assert.equal(data.warranty_days, 60);
  } finally {
    server.close();
  }
});

test('Customer requests: Hạng thành viên theo điểm trọn đời quyết định số ngày bảo hành', async () => {
  const { fakeRepo, service } = setup();
  fakeRepo.customers.get('10').lifetime_points = 650;
  const { server, request } = await startServer(service);
  try {
    const res = await request('', { method: 'POST', body: { service_address_id: '101', items: [{ service_id: '1' }] } });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.request.customer_tier_code, 'gold');
    assert.equal(res.body.data.request.warranty_days, 90);
  } finally {
    server.close();
  }
});

test('Customer requests: Chặn thiết bị của khách khác, khung giờ sai, số lượng vượt mức và giá trị lạ', async () => {
  const { service } = setup();
  const { server, request } = await startServer(service);
  const base = { service_address_id: '101', items: [{ service_id: '1' }] };
  try {
    const foreignDevice = await request('', { method: 'POST', body: { ...base, device_id: '8' } });
    assert.equal(foreignDevice.status, 404);
    assert.equal(foreignDevice.body.code, 'DEVICE_NOT_FOUND');

    const endBeforeStart = await request('', {
      method: 'POST',
      body: { ...base, preferred_time: '2026-11-10T03:00:00.000Z', preferred_time_end: '2026-11-10T01:00:00.000Z' },
    });
    assert.equal(endBeforeStart.status, 400);
    assert.equal(endBeforeStart.body.code, 'VALIDATION_ERROR');

    const endWithoutStart = await request('', { method: 'POST', body: { ...base, preferred_time_end: '2026-11-10T03:00:00.000Z' } });
    assert.equal(endWithoutStart.status, 400);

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
    assert.equal(hackReq.status, 403);
    assert.equal(hackReq.body.code, 'FORBIDDEN');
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
    assert.equal(idorDecide.status, 403);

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
  } finally {
    server.close();
  }
});
