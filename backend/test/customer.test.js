import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createCustomerService } from '../src/services/customer.service.js';
import { createServiceRequestService } from '../src/services/service-request.service.js';
import { createAuthService } from '../src/services/auth.service.js';
import { hashPassword } from '../src/utils/password.js';

test('Customer & Guest: public services, dashboard, requests, cancel, quotation decision, history, profile, and addresses', async () => {
  const validToken = 'b'.repeat(64);
  const mockUser = {
    user_id: '10',
    username: 'cust01',
    email: 'cust01@example.com',
    account_status: 'ACTIVE',
    role: {
      role_id: '2',
      role_code: 'CUSTOMER',
      role_name: 'Customer',
    },
  };
  let currentPasswordHash = await hashPassword('OldPass123!');
  let mockProfile = {
    user_id: '10',
    full_name: 'Customer Original',
    phone: '0911223344',
    ava_storage_reference: null,
  };
  let loggedOutUserId = null;

  const userRepo = {
    findAccountById: async (id) => (id === '10' ? mockUser : null),
    findCredentialsByIdentifier: async () => ({ ...mockUser, password_hash: currentPasswordHash }),
    findAccountByIdForShare: async id => id === '10' ? mockUser : null,
    findCredentialsByUserId: async id => id === '10' ? { ...mockUser, password_hash: currentPasswordHash } : null,
    findProfileByUserId: async (id) => (id === '10' ? mockProfile : null),
    updatePassword: async (_id, hash) => {
      currentPasswordHash = hash;
    },
    updateProfile: async (_id, fields) => {
      mockProfile = { ...mockProfile, ...fields };
      return mockProfile;
    },
  };

  const addresses = [];
  let nextAddressId = 1;
  const customerRepo = {
    ensureCustomerByUserId: async (userId) => ({
      customer_id: '100',
      user_id: userId,
      customer_name: mockProfile.full_name,
      phone: mockProfile.phone,
      email: mockUser.email,
    }),
    findCustomerByUserId: async (userId) => ({
      customer_id: '100',
      user_id: userId,
      customer_name: mockProfile.full_name,
      phone: mockProfile.phone,
      email: mockUser.email,
    }),
    clearDefaultAddress: async () => {
      for (const a of addresses) a.is_default = false;
    },
    listAddresses: async () => addresses,
    findAddressById: async (addressId) => addresses.find((a) => a.address_id === String(addressId)) || null,
    insertAddress: async (customerId, input) => {
      const item = { address_id: String(nextAddressId++), customer_id: customerId, ...input };
      addresses.push(item);
      return item;
    },
    updateAddress: async (addressId, _customerId, input) => {
      const idx = addresses.findIndex((a) => a.address_id === String(addressId));
      if (idx === -1) return null;
      addresses[idx] = { ...addresses[idx], ...input };
      return addresses[idx];
    },
    deleteAddress: async (addressId) => {
      const idx = addresses.findIndex((a) => a.address_id === String(addressId));
      if (idx === -1) return false;
      addresses.splice(idx, 1);
      return true;
    },
  };

  const mockServices = [
    { service_id: '1', service_code: 'AC-01', service_name: 'Sửa điều hòa', category_name: 'Điện lạnh' },
  ];
  const mockRequests = [];
  const mockQuotations = [
    {
      quotation_id: '500',
      request_id: '1',
      version_no: 1,
      quotation_status: 'SENT',
      total_amount: '550000.00',
      customer_decision: null,
      items: [{ quotation_item_id: '1', description: 'Thay tụ điều hòa', line_total: '550000.00' }],
    },
  ];

  const serviceRequestRepo = {
    listAvailableServices: async () => mockServices,
    getCustomerDashboardSummary: async () => ({
      counts: {
        total_requests: mockRequests.length,
        pending_requests: mockRequests.filter((r) => r.request_status === 'PENDING').length,
        active_requests: 0,
        completed_requests: 0,
        pending_quotations: 1,
      },
      recent_requests: mockRequests,
    }),
    findServicesByIds: async (ids) => mockServices.filter((s) => ids.map(String).includes(s.service_id)),
    insertRequest: async (data) => {
      const created = {
        request_id: String(mockRequests.length + 1),
        ...data,
      };
      mockRequests.push(created);
      return created;
    },
    listRequestsByCustomer: async () => ({ items: mockRequests, total: mockRequests.length }),
    findRequestDetail: async (requestId) => mockRequests.find((r) => r.request_id === String(requestId)) || null,
    findRequestForUpdate: async (requestId) => mockRequests.find((r) => r.request_id === String(requestId)) || null,
    cancelRequest: async ({ requestId, reason }) => {
      const reqItem = mockRequests.find((r) => r.request_id === String(requestId));
      reqItem.request_status = 'CANCELLED';
      reqItem.cancel_reason = reason;
      return reqItem;
    },
    listQuotationsByCustomer: async () => mockQuotations,
    findQuotationForUpdate: async (quotationId) =>
      mockQuotations.find((q) => q.quotation_id === String(quotationId)) || null,
    recordQuotationDecision: async ({ quotationId, decision, rejection_reason }) => {
      const q = mockQuotations.find((item) => item.quotation_id === String(quotationId));
      q.customer_decision = decision;
      q.quotation_status = decision;
      q.rejection_reason = rejection_reason || null;
      return q;
    },
    listServiceHistoryByCustomer: async () => ({
      items: mockRequests.filter((r) => r.request_status === 'CANCELLED'),
      total: 1,
    }),
  };

  const sessionService = {
    authenticate: async (token) => {
      if (token === validToken) return mockUser;
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHORIZED' });
    },
    getProfile: async () => mockProfile,
    logoutAll: async (userId) => {
      loggedOutUserId = userId;
    },
  };

  const mockTx = async (cb) => cb({});

  const authService = createAuthService({
    transaction: mockTx,
    repository: () => userRepo,
  });

  const customerService = createCustomerService({
    transaction: mockTx,
    customerRepository: () => customerRepo,
    userRepository: () => userRepo,
  });

  const serviceRequestService = createServiceRequestService({
    transaction: mockTx,
    serviceRequestRepository: () => serviceRequestRepo,
    customerRepository: () => customerRepo,
    userRepository: () => userRepo,
  });

  const server = createApp({
    authService,
    sessionService,
    customerService,
    serviceRequestService,
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { Authorization: `Bearer ${validToken}`, 'Content-Type': 'application/json' };

  try {
    // 0. #1 Public Service List (Guest Access - không cần token)
    const guestSvcRes = await fetch(`${base}/services`);
    assert.equal(guestSvcRes.status, 200);
    const guestSvcBody = await guestSvcRes.json();
    assert.equal(guestSvcBody.data.items.length, 1);

    const custSvcRes = await fetch(`${base}/customer/services`);
    assert.equal(custSvcRes.status, 200);

    // 1. Cập nhật hồ sơ cá nhân (#26)
    const updateProfileRes = await fetch(`${base}/auth/me/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ full_name: 'Customer Renamed', phone: '0988776655' }),
    });
    assert.equal(updateProfileRes.status, 200);
    const profileData = await updateProfileRes.json();
    assert.equal(profileData.data.profile.full_name, 'Customer Renamed');

    // 2. Đổi mật khẩu (#26)
    const changePassRes = await fetch(`${base}/auth/change-password`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        current_password: 'OldPass123!',
        new_password: 'NewPassword123!',
        confirm_password: 'NewPassword123!',
      }),
    });
    assert.equal(changePassRes.status, 200);
    assert.equal(loggedOutUserId, '10');

    // 3. Thêm địa chỉ mới (#26)
    const addAddrRes = await fetch(`${base}/customer/addresses`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        address_text: '123 Đường Cầu Giấy, Hà Nội',
        contact_name: 'Khánh',
        contact_phone: '0988776655',
        is_default: true,
      }),
    });
    assert.equal(addAddrRes.status, 201);

    // 4. Tạo yêu cầu sửa chữa mới (#24 Submit Service Request)
    const createReqRes = await fetch(`${base}/customer/requests`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        address_id: 1,
        problem_description: 'Điều hòa chảy nước dàn lạnh và không mát',
        preferred_time: '2026-11-01T09:00:00Z',
        service_ids: [1],
      }),
    });
    assert.equal(createReqRes.status, 201);
    const createdReqBody = await createReqRes.json();
    assert.equal(createdReqBody.data.request.request_status, 'PENDING');

    // 5. Xem Customer Dashboard (#23)
    const dashRes = await fetch(`${base}/customer/dashboard`, { headers });
    assert.equal(dashRes.status, 200);
    const dashBody = await dashRes.json();
    assert.equal(dashBody.data.dashboard.counts.total_requests, 1);

    // 6. Hủy yêu cầu sửa chữa khi còn PENDING (#24)
    const cancelRes = await fetch(`${base}/customer/requests/1/cancel`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason: 'Tôi đã tự vệ sinh lưới lọc và máy chạy lại bình thường' }),
    });
    assert.equal(cancelRes.status, 200);
    const cancelBody = await cancelRes.json();
    assert.equal(cancelBody.data.request.request_status, 'CANCELLED');

    // 7. Xem & Phê duyệt báo giá (#25 Quotation Review & Decision)
    const listQuotRes = await fetch(`${base}/customer/quotations`, { headers });
    assert.equal(listQuotRes.status, 200);
    const decideQuotRes = await fetch(`${base}/customer/quotations/500/decision`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    assert.equal(decideQuotRes.status, 200);
    const decideBody = await decideQuotRes.json();
    assert.equal(decideBody.data.quotation.customer_decision, 'APPROVED');

    // 8. Xem lịch sử sửa chữa (#26 Service History)
    const histRes = await fetch(`${base}/customer/history`, { headers });
    assert.equal(histRes.status, 200);
    const histBody = await histRes.json();
    assert.equal(histBody.data.items.length, 1);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
