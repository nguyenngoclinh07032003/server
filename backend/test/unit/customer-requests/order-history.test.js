import test from 'node:test';
import assert from 'node:assert/strict';
import { Op } from 'sequelize';
import { dateRangeWhere } from '../../../src/shared/utils/history-filter.js';
import { containsLike } from '../../../src/shared/utils/sql-like.js';
import { customerRequestListQuerySchema } from '../../../src/modules/customer-requests/customer-requests.validator.js';
import { jobListQuerySchema } from '../../../src/modules/technician-jobs/technician-jobs.validator.js';
import { createCustomerRequestsService } from '../../../src/modules/customer-requests/customer-requests.service.js';
import { createTechnicianJobsService } from '../../../src/modules/technician-jobs/technician-jobs.service.js';
import { createCustomerRequestsRepository } from '../../../src/modules/customer-requests/customer-requests.repository.js';
import { createTechnicianJobsRepository } from '../../../src/modules/technician-jobs/technician-jobs.repository.js';
import { getModels } from '../../../src/db/sequelize.models.js';
import { sequelize } from '../../../src/config/sequelize.js';

// Thay tạm phương thức của model Sequelize thật để đọc điều kiện truy vấn mà không cần DB.
async function withStubs(stubs, run) {
  const saved = stubs.map(([model, name]) => [model, name, model[name]]);
  stubs.forEach(([model, name, fn]) => { model[name] = fn; });
  try { return await run(); } finally { saved.forEach(([model, name, fn]) => { model[name] = fn; }); }
}

test('Lịch sử đơn: khoảng ngày tính trọn ngày theo giờ VN, tìm mã đơn thoát ký tự đại diện', () => {
  assert.equal(dateRangeWhere({}), null);
  const range = dateRangeWhere({ from: '2026-11-14', to: '2026-11-14' });
  assert.equal(range[Op.gte].toISOString(), '2026-11-13T17:00:00.000Z');
  assert.equal(range[Op.lt].toISOString(), '2026-11-14T17:00:00.000Z');
  assert.deepEqual(containsLike('REQ_1%'), { [Op.iLike]: '%REQ\\_1\\%%' });
});

test('Lịch sử đơn: schema khách nhận trạng thái bảo hành / huỷ cụ thể, tìm kiếm và ngày; chặn ngày sai', () => {
  for (const status of ['WARRANTY_PENDING', 'OUT_OF_WARRANTY', 'PENDING_REVIEW', 'CANCELLED_BY_STAFF']) {
    assert.equal(customerRequestListQuerySchema.safeParse({ status }).success, true, status);
  }
  const ok = customerRequestListQuerySchema.parse({ search: ' REQ-1 ', from: '2026-11-01', to: '2026-11-14' });
  assert.equal(ok.search, 'REQ-1');
  assert.equal(customerRequestListQuerySchema.safeParse({ from: '2026-11-15', to: '2026-11-14' }).success, false);
  assert.equal(customerRequestListQuerySchema.safeParse({ from: '14/11/2026' }).success, false);
});

test('Lịch sử việc thợ: schema nhận CANCELLED, tìm kiếm, ngày; tham số lạ bị chặn', () => {
  assert.equal(jobListQuerySchema.parse({ status: 'CANCELLED' }).status, 'CANCELLED');
  assert.equal(jobListQuerySchema.safeParse({ search: 'REQ', from: '2026-11-01', to: '2026-11-02' }).success, true);
  assert.equal(jobListQuerySchema.safeParse({ sort: 'x' }).success, false);
  assert.equal(jobListQuerySchema.safeParse({ from: '2026-11-03', to: '2026-11-02' }).success, false);
});

test('Lịch sử đơn khách: service chuyển bộ lọc xuống repository; tab ACTIVE gồm cả đơn bảo hành', async () => {
  let args = null;
  const service = createCustomerRequestsService({
    repository: () => ({
      async listCustomerRequests(a) { args = a; return { items: [], total: 0 }; },
    }),
  });
  await service.listRequests('57', { status: 'ACTIVE', search: 'REQ-14', from: '2026-11-01', to: '2026-11-14' });
  assert.deepEqual(args, { userId: '57', status: 'ACTIVE', search: 'REQ-14', from: '2026-11-01', to: '2026-11-14', page: 1, limit: 10 });

  let bind;
  const emptyPage = await withStubs([[sequelize, 'query', async (_sql, options) => {
    bind = options.bind;
    return [{ request_id: null, total: '4' }];
  }]], () => createCustomerRequestsRepository().listCustomerRequests({ ...args, page: 2 }));
  assert.deepEqual(emptyPage, { items: [], total: 4 });
  assert.equal(bind.userId, '57');
  assert.ok(bind.statuses.includes('WARRANTY_PENDING'));
  assert.ok(bind.statuses.includes('OUT_OF_WARRANTY'));
  assert.equal(bind.search, '%REQ-14%');
  assert.equal(bind.from.toISOString(), '2026-10-31T17:00:00.000Z');
  assert.equal(bind.to.toISOString(), '2026-11-14T17:00:00.000Z');
  assert.equal(bind.offset, 10);
});

test('Lịch sử việc thợ: service chuyển bộ lọc xuống repository; tìm mã đơn lọc theo visit, ngày theo assigned_at', async () => {
  let args = null;
  const service = createTechnicianJobsService({
    repository: () => ({ async listJobs(a) { args = a; return { items: [], total: 0 }; } }),
  });
  await service.listJobs('54', { status: 'CANCELLED', search: 'REQ-14', from: '2026-11-14' });
  assert.deepEqual(args, { technicianId: '54', status: 'CANCELLED', search: 'REQ-14', from: '2026-11-14', page: 1, limit: 20 });

  const { technician_assignment: Assignment, repair_visit: Visit } = getModels();
  let where = null;
  let countWhere = null;
  let visitWhere = null;
  await withStubs([
    [Visit, 'findAll', async (o) => { visitWhere = o.include[0].where; return [{ visit_id: '7' }, { visit_id: '9' }]; }],
    [Assignment, 'findAll', async (o) => { where = o.where; return []; }],
    [Assignment, 'count', async (o) => { countWhere = o.where; return 0; }],
  ], () => createTechnicianJobsRepository().listJobs({ ...args, technicianId: '54' }));
  assert.deepEqual(visitWhere, { request_code: { [Op.iLike]: '%REQ-14%' } });
  assert.deepEqual(where.visit_id, { [Op.in]: ['7', '9'] });
  assert.deepEqual(countWhere, where);
  assert.equal(where.assignment_status, 'CANCELLED');
  assert.equal(where.assigned_at[Op.gte].toISOString(), '2026-11-13T17:00:00.000Z');
});

test('Danh sách việc thợ: thợ chính nhận danh mục đang giao cho thợ phụ (như chi tiết việc), một câu cho cả trang', async () => {
  const { technician_assignment: Assignment } = getModels();
  const plain = (o) => ({ ...o, get: () => o });
  const supportQueries = [];
  const rows = [
    plain({ assignment_id: '1', visit_id: '5', assignment_role: 'LEAD' }),
    plain({ assignment_id: '2', visit_id: '6', assignment_role: 'LEAD' }),
    plain({ assignment_id: '3', visit_id: '7', assignment_role: 'SUPPORT', support_category_ids: ['1'] }),
  ];
  const result = await withStubs([
    [Assignment, 'findAll', async (o) => {
      if (!o.raw) return rows;
      supportQueries.push(o.where);
      return [{ visit_id: '5', support_category_ids: [1] }, { visit_id: '5', support_category_ids: [4] }];
    }],
    [Assignment, 'count', async () => 3],
  ], () => createTechnicianJobsRepository().listJobs({ technicianId: '54', status: 'ALL', page: 1, limit: 20 }));
  assert.equal(supportQueries.length, 1, 'một câu cho cả trang');
  assert.deepEqual(supportQueries[0].visit_id, { [Op.in]: ['5', '6'] });
  assert.equal(supportQueries[0].assignment_role, 'SUPPORT');
  assert.deepEqual(result.items.map((j) => j.team_support_category_ids), [['1', '4'], [], undefined]);
});
