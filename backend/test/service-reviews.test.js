import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createServiceReviewsService, maskCustomerName } from '../src/modules/service-reviews/service-reviews.service.js';
import { createServiceReviewsRoutes } from '../src/modules/service-reviews/service-reviews.routes.js';
import { errorHandler } from '../src/shared/middlewares/error-handler.js';

function fakeRepo({ active = true, stats = { count: 3, avg: '4.6667', five_star: 2 }, rows } = {}) {
  const calls = [];
  return {
    calls,
    repo: () => ({
      async findActiveService(id) { calls.push(['find', id]); return active ? { service_id: id } : null; },
      async stats(id) { calls.push(['stats', id]); return stats; },
      async list(id, f) {
        calls.push(['list', id, f]);
        return rows ?? [
          { review_id: '9', rating: 5, review_text: 'Thợ đến đúng giờ', created_at: new Date('2026-11-10T03:00:00Z'), customer_name: 'Nguyễn Văn An', phone: '0901234567' },
          { review_id: '7', rating: 4, review_text: null, created_at: new Date('2026-11-09T03:00:00Z'), customer_name: 'hieu' },
        ];
      },
    }),
  };
}

test('Che tên khách: giữ họ, còn lại chữ cái đầu', () => {
  assert.equal(maskCustomerName('Nguyễn Văn An'), 'Nguyễn V. A.');
  assert.equal(maskCustomerName('  Trần   thị  bích '), 'Trần T. B.');
  assert.equal(maskCustomerName('hieu'), 'h***');
  assert.equal(maskCustomerName(''), 'Khách hàng');
  assert.equal(maskCustomerName(null), 'Khách hàng');
});

test('Đánh giá theo dịch vụ: tổng hợp điểm, che tên, không lộ SĐT', async () => {
  const { repo, calls } = fakeRepo();
  const data = await createServiceReviewsService({ repository: repo }).list({ id: '80' }, {});
  assert.deepEqual(data.summary, { rating_average: 4.7, rating_count: 3, five_star_count: 2, satisfaction_percent: 67 });
  assert.deepEqual(data.items[0], {
    review_id: 9, customer_display_name: 'Nguyễn V. A.', rating: 5, review_text: 'Thợ đến đúng giờ', created_at: '2026-11-10T03:00:00.000Z',
  });
  assert.equal(data.items[1].customer_display_name, 'h***');
  assert.ok(!JSON.stringify(data).includes('0901234567'));
  assert.deepEqual(data.pagination, { page: 1, limit: 10, total: 3, totalPages: 1 });
  assert.deepEqual(calls.find((c) => c[0] === 'list'), ['list', '80', { page: 1, limit: 10 }]);
});

test('Đánh giá theo dịch vụ: chưa có đánh giá -> điểm null, danh sách rỗng', async () => {
  const { repo } = fakeRepo({ stats: { count: 0, avg: null, five_star: 0 }, rows: [] });
  const data = await createServiceReviewsService({ repository: repo }).list({ id: '81' }, { page: '2', limit: '5' });
  assert.deepEqual(data.summary, { rating_average: null, rating_count: 0, five_star_count: 0, satisfaction_percent: null });
  assert.deepEqual(data.items, []);
  assert.deepEqual(data.pagination, { page: 2, limit: 5, total: 0, totalPages: 1 });
});

test('Đánh giá theo dịch vụ: id sai, tham số lạ -> 400; dịch vụ không có/đã ẩn -> 404', async () => {
  const svc = createServiceReviewsService({ repository: fakeRepo().repo });
  await assert.rejects(svc.list({ id: 'abc' }, {}), { code: 'VALIDATION_ERROR' });
  await assert.rejects(svc.list({ id: '0' }, {}), { code: 'VALIDATION_ERROR' });
  await assert.rejects(svc.list({ id: '80' }, { limit: '50' }), { code: 'VALIDATION_ERROR' });
  await assert.rejects(svc.list({ id: '80' }, { sort: 'rating' }), { code: 'VALIDATION_ERROR' });
  const hidden = createServiceReviewsService({ repository: fakeRepo({ active: false }).repo });
  await assert.rejects(hidden.list({ id: '80' }, {}), { code: 'SERVICE_NOT_FOUND' });
});

test('GET /customer/services/:id/reviews: không cần đăng nhập, có cache, 404 khi không có dịch vụ', async () => {
  const app = express();
  app.use('/api/v1/customer/services', createServiceReviewsRoutes(createServiceReviewsService({ repository: fakeRepo().repo })));
  app.use('/api/v1/hidden', createServiceReviewsRoutes(createServiceReviewsService({ repository: fakeRepo({ active: false }).repo })));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const ok = await fetch(`${root}/customer/services/80/reviews`);
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(body.code, 'SERVICE_REVIEWS_RETRIEVED');
    assert.equal(body.data.items.length, 2);
    assert.match(ok.headers.get('cache-control'), /max-age=60/);
    assert.equal((await fetch(`${root}/hidden/80/reviews`)).status, 404);
    assert.equal((await fetch(`${root}/customer/services/x/reviews`)).status, 400);
  } finally { server.close(); }
});
