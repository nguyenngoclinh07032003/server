import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createReportsService } from '../src/modules/reports/reports.service.js';

// 2026-11-17 10:00 giờ Việt Nam = 03:00 UTC.
const NOW = Date.parse('2026-11-17T03:00:00Z');

// Repository giả: ghi lại tham số nhận được, trả dữ liệu cố định.
function fakeRepo() {
  const calls = [];
  return {
    calls,
    async createdTotals(p) { calls.push(['createdTotals', p]); return { created: 5, standard: 4, warranty: 1, source_app: 3, source_hotline: 1, source_rework: 1 }; },
    async statusBreakdown() { return [{ status: 'COMPLETED', count: 2 }, { status: 'RECEIVED', count: 3 }]; },
    async closedTotals() { return { completed: 2, cancelled: 1 }; },
    async daily() { return { created: [{ day: '2026-11-16', count: 4 }, { day: '2026-11-17', count: 1 }], completed: [{ day: '2026-11-17', count: 2 }] }; },
    async revenue() { return [{ day: '2026-11-16', amount: 1250000, counted: 2, missing: 0 }, { day: '2026-11-17', amount: 300000, counted: 1, missing: 1 }]; },
    async openByStatus() { return [{ status: 'RECEIVED', count: 3 }, { status: 'ASSIGNED', count: 1 }, { status: 'IN_PROGRESS', count: 2 }, { status: 'WARRANTY_PENDING', count: 1 }]; },
    async technicianStats(p) {
      calls.push(['technicianStats', p]);
      return [{ user_id: '54', employee_code: 'NV054', full_name: 'Thợ A', accepting: true, active_jobs: 2, assigned: 5, completed: 3,
        ended_early: 1, late_arrivals: 1, rating_avg: '4.666', review_count: 3 }];
    },
    async listJobs(args) {
      calls.push(['listJobs', args]);
      return {
        total: 2,
        items: [
          { request_id: '9', request_code: 'REQ-9', request_status: 'ASSIGNED', request_type: 'STANDARD', request_source: 'APP',
            contact_name_snapshot: 'Khách A', service_address_snapshot: '12 ngõ 3, Láng, Hà Nội',
            preferred_time: new Date('2026-11-17T01:00:00Z'), preferred_time_end: new Date('2026-11-17T03:00:00Z'),
            scheduled_start: new Date('2026-11-17T02:15:00Z'), arrived_at: null, travel_started_at: null,
            technician_id: '54', technician_name: 'Thợ A', technician_code: 'NV054', visit_status: 'SCHEDULED',
            now_utc: new Date(NOW), created_at: new Date('2026-11-16T00:00:00Z'), updated_at: new Date('2026-11-16T00:00:00Z') },
          { request_id: '10', request_code: 'REQ-10', request_status: 'RECEIVED', request_type: 'WARRANTY', request_source: 'APP',
            contact_name_snapshot: 'Khách B', service_address_snapshot: 'Cầu Giấy, Hà Nội',
            preferred_time: new Date('2026-11-18T01:00:00Z'), technician_id: null,
            now_utc: new Date(NOW), created_at: new Date('2026-11-17T00:00:00Z'), updated_at: new Date('2026-11-17T00:00:00Z') },
        ],
      };
    },
  };
}

test('Báo cáo: kỳ mặc định 30 ngày theo giờ Việt Nam, đổi sang mốc UTC [from, to)', async () => {
  const repo = fakeRepo();
  const service = createReportsService({ repository: () => repo, now: () => NOW });
  const result = await service.technicians({});
  assert.deepEqual(result.period, { from: '2026-10-19', to: '2026-11-17', days: 30 });
  assert.deepEqual(repo.calls[0][1], { from: '2026-10-18 17:00:00.000', to: '2026-11-17 17:00:00.000' });
  assert.deepEqual(result.items[0], {
    technician_id: 54, full_name: 'Thợ A', employee_code: 'NV054', is_accepting_jobs: true, active_jobs: 2,
    assigned: 5, completed: 3, ended_early: 1, late_arrivals: 1, rating_average: 4.7, review_count: 3,
  });
});

test('Báo cáo: kỳ không hợp lệ trả 400 (from sau to, quá 366 ngày, ngày không tồn tại, tham số lạ)', async () => {
  const service = createReportsService({ repository: () => fakeRepo(), now: () => NOW });
  for (const query of [
    { from: '2026-11-10', to: '2026-11-01' },
    { from: '2025-01-01', to: '2026-11-17' },
    { from: '2026-02-30' },
    { to: '2026-13-45' },
    { from: '2026/11/01' },
    { period: 'week' },
  ]) {
    await assert.rejects(service.summary(query), (e) => e.status === 400 && e.code === 'VALIDATION_ERROR', JSON.stringify(query));
  }
  // Đúng 366 ngày vẫn được.
  assert.equal((await service.technicians({ from: '2025-11-17', to: '2026-11-17' })).period.days, 366);
});

test('Báo cáo tổng quan: chuỗi theo ngày đủ mọi ngày (ngày trống = 0), đơn đang mở gom theo nhóm trạng thái', async () => {
  const service = createReportsService({ repository: () => fakeRepo(), now: () => NOW });
  const r = await service.summary({ from: '2026-11-15', to: '2026-11-17' });
  assert.deepEqual(r.daily, [
    { date: '2026-11-15', created: 0, completed: 0 },
    { date: '2026-11-16', created: 4, completed: 0 },
    { date: '2026-11-17', created: 1, completed: 2 },
  ]);
  assert.deepEqual(r.requests, { created: 5, by_type: { STANDARD: 4, WARRANTY: 1 },
    by_source: { APP: 3, HOTLINE: 1, REWORK: 1 }, completed: 2, cancelled: 1 });
  assert.deepEqual(r.open_now, { total: 7, by_group: { WAITING_TECHNICIAN: 3, IN_SERVICE: 3, AWAITING_PAYMENT: 0,
    AWAITING_ACCEPTANCE: 0, WARRANTY_REVIEW: 1 } });
  assert.deepEqual(r.status_breakdown, [{ status: 'COMPLETED', count: 2 }, { status: 'RECEIVED', count: 3 }]);
});

test('Báo cáo tổng quan: doanh thu = tổng hóa đơn đơn hoàn tất theo ngày VN, ngày trống = 0, đếm đơn thiếu số tiền', async () => {
  const service = createReportsService({ repository: () => fakeRepo(), now: () => NOW });
  const r = await service.summary({ from: '2026-11-15', to: '2026-11-17' });
  assert.deepEqual(r.revenue, {
    total: 1550000, orders_counted: 3, orders_missing_amount: 1,
    daily: [{ date: '2026-11-15', amount: 0 }, { date: '2026-11-16', amount: 1250000 }, { date: '2026-11-17', amount: 300000 }],
  });
});

test('Báo cáo việc: lọc truyền xuống repository, tính số phút quá giờ hẹn, thợ null khi chưa có', async () => {
  const repo = fakeRepo();
  const service = createReportsService({ repository: () => repo, now: () => NOW });
  const r = await service.jobs({ view: 'OVERDUE', status: 'ASSIGNED', technician_id: '54', page: '2', limit: '1' });
  assert.deepEqual(repo.calls[0][1], { view: 'OVERDUE', status: 'ASSIGNED', technicianId: '54', limit: 1, offset: 1 });
  const [late, upcoming] = r.items;
  // Giờ hẹn theo lượt đến (02:15 UTC), bây giờ 03:00 UTC -> quá 45 phút.
  assert.equal(late.appointment_start, '2026-11-17T02:15:00.000Z');
  assert.equal(late.overdue_minutes, 45);
  assert.deepEqual(late.technician, { technician_id: 54, full_name: 'Thợ A', employee_code: 'NV054' });
  // Chưa tới giờ hẹn -> null; chưa có thợ -> technician null.
  assert.equal(upcoming.overdue_minutes, null);
  assert.equal(upcoming.technician, null);
  assert.deepEqual(r.pagination, { page: 2, limit: 1, total: 2, totalPages: 2 });

  for (const query of [{ view: 'LATE' }, { status: 'COMPLETED' }, { technician_id: 'abc' }, { limit: '500' }]) {
    await assert.rejects(service.jobs(query), (e) => e.status === 400, JSON.stringify(query));
  }
});

test('Báo cáo việc dùng kỳ sáu tháng theo giờ Việt Nam và giữ bộ lọc phân trang', async () => {
  const repo = fakeRepo();
  const service = createReportsService({ repository: () => repo, now: () => NOW });
  const result = await service.jobs({ from: '2026-06-01', to: '2026-11-30', view: 'PENDING', page: '2', limit: '1' });
  assert.deepEqual(repo.calls[0][1], {
    view: 'PENDING', status: null, technicianId: null, limit: 1, offset: 1,
    period: { from: '2026-05-31 17:00:00.000', to: '2026-11-30 17:00:00.000' },
  });
  assert.equal(result.pagination.total, 2);
  await assert.rejects(service.jobs({ from: '2026-12-01', to: '2026-11-30' }), { status: 400, code: 'VALIDATION_ERROR' });
  await assert.rejects(service.jobs({ from: '2024-01-01', to: '2026-11-30' }), { status: 400, code: 'VALIDATION_ERROR' });
});

test('Báo cáo qua HTTP: cần đăng nhập và quyền report.read', async () => {
  const tokens = { MANAGER: 'a1'.repeat(32), TECH: 'b2'.repeat(32), CUSTOMER: 'c3'.repeat(32) };
  const accounts = {
    [tokens.MANAGER]: { user_id: '7', role: { role_code: 'MANAGER' }, permissions: ['report.read'] },
    [tokens.TECH]: { user_id: '54', role: { role_code: 'TECHNICIAN' }, permissions: ['request.read.assigned'] },
    [tokens.CUSTOMER]: { user_id: '57', role: { role_code: 'CUSTOMER' }, permissions: ['request.read.own'] },
  };
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw Object.assign(new Error('x'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const reportsService = createReportsService({ repository: () => fakeRepo(), now: () => NOW });
  const server = createApp({ sessionService, reportsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/reports`;
  const get = async (path, token) => {
    const r = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: r.status, body: await r.json() };
  };
  try {
    assert.equal((await get('/summary')).status, 401);
    for (const token of [tokens.TECH, tokens.CUSTOMER]) assert.equal((await get('/summary', token)).status, 403);
    const summary = await get('/summary?from=2026-11-15&to=2026-11-17', tokens.MANAGER);
    assert.equal(summary.status, 200);
    assert.equal(summary.body.code, 'REPORT_SUMMARY_RETRIEVED');
    assert.equal(summary.body.data.daily.length, 3);
    assert.equal((await get('/technicians', tokens.MANAGER)).body.code, 'TECHNICIAN_REPORT_RETRIEVED');
    assert.equal((await get('/jobs?view=PENDING', tokens.MANAGER)).body.code, 'JOB_REPORT_RETRIEVED');
    assert.equal((await get('/jobs?from=2026-06-01&to=2026-11-30', tokens.MANAGER)).status, 200);
    const bad = await get('/jobs?view=LATE', tokens.MANAGER);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
  } finally { server.close(); }
});
