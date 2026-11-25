// Hợp đồng truy vấn danh sách có phân trang (findAndCountAll) của 8 repository, trước / sau khi chuyển sang base findPage.
// Cách làm (snapshot): chặn findAndCountAll của model THẬT, ghi "dấu vân tay" toàn bộ tham số gửi xuống ORM
// (where kể cả khóa Op, include, order, limit / offset, raw / nest / distinct) và giá trị trả về.
// UPDATE_SNAPSHOT=1 ghi lại file fixtures/list-query-contract.json (chỉ làm khi CỐ Ý đổi truy vấn); bình thường so khớp tuyệt đối.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { Sequelize, Op } from 'sequelize';
import { getModels } from '../src/db/sequelize.models.js';
import { createCashHandoversRepository } from '../src/modules/cash-handovers/cash-handovers.repository.js';
import { createLoyaltyRepository } from '../src/modules/loyalty/loyalty.repository.js';
import { createNotificationsRepository } from '../src/modules/notifications/notifications.repository.js';
import { createOfficeRequestsRepository } from '../src/modules/office-requests/office-requests.repository.js';
import { createOfficeReviewsRepository } from '../src/modules/office-reviews/office-reviews.repository.js';
import { createServiceCatalogRepository } from '../src/modules/service-catalog/service-catalog.repository.js';
import { createServiceCategoryRepository } from '../src/modules/service-categories/service-category.repository.js';

const FIXTURE = new URL('./fixtures/list-query-contract.json', import.meta.url);
const database = new Sequelize('postgres://contract:contract@127.0.0.1:1/contract', { logging: false });
const models = getModels(database);
const TX = { id: 'tx' };
const ctx = { sequelize: database, transaction: TX };
const OPS = new Map(Object.entries(Op).map(([key, symbol]) => [symbol, `Op.${key}`]));

// Dấu vân tay ổn định: model -> tên, khóa Symbol (Op) -> 'Op.x', object sắp theo khóa, bỏ transaction (kiểm riêng).
function fp(value) {
  if (value === TX) return '<TX>';
  if (Array.isArray(value)) return value.map(fp);
  if (typeof value === 'function') return value.name ? `Model:${value.name}` : '<fn>';
  if (typeof value === 'symbol') return OPS.get(value) ?? String(value);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    const keys = Reflect.ownKeys(value).filter((k) => value[k] !== undefined)
      .map((k) => [typeof k === 'symbol' ? (OPS.get(k) ?? String(k)) : k, value[k]]);
    return Object.fromEntries(keys.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, fp(v)]));
  }
  return value;
}

// Chặn findAndCountAll: raw -> trả dòng thường; không raw -> trả "instance" có get({ plain }).
function spyLists(t, modelNames) {
  const calls = [];
  for (const name of modelNames) {
    t.mock.method(models[name], 'findAndCountAll', async (o) => {
      calls.push({ model: name, options: o });
      const rows = [{ id: 1, nested: { a: 1 } }, { id: 2, nested: { a: 2 } }];
      return { rows: o.raw ? rows : rows.map((r) => ({ ...r, get: ({ plain }) => (plain ? { ...r } : r) })), count: 2 };
    });
  }
  return calls;
}

// [tên, model bị chặn, tạo repo, các lần gọi]
const CASES = [
  ['cash-handovers.listHandovers', ['collection_handover'], createCashHandoversRepository, [
    (r) => r.listHandovers({ limit: 20, offset: 0 }),
    (r) => r.listHandovers({ technicianId: '40', status: 'SUBMITTED', limit: 10, offset: 20 }),
  ]],
  ['loyalty.listPointHistory', ['loyalty_point_transaction'], createLoyaltyRepository, [
    (r) => r.listPointHistory('7', { page: 1, limit: 20 }),
    (r) => r.listPointHistory('7', { page: 3, limit: 10 }),
  ]],
  ['notifications.list', ['notification'], createNotificationsRepository, [
    (r) => r.list({ recipientId: '5', unreadOnly: false, page: 1, limit: 20 }),
    (r) => r.list({ recipientId: '5', unreadOnly: true, page: 2, limit: 50 }),
  ]],
  ['office-requests.listRequests', ['service_request'], createOfficeRequestsRepository, [
    (r) => r.listRequests({ limit: 20, offset: 0 }),
    (r) => r.listRequests({ statuses: ['RECEIVED', 'ASSIGNED'], search: 'REQ', requestType: 'STANDARD', source: 'HOTLINE',
      customerId: '3', sort: 'preferred_time', order: 'asc', limit: 10, offset: 30 }),
    (r) => r.listRequests({ customerUserId: '10', limit: 20, offset: 0 }),
  ]],
  ['office-reviews.listQueue', ['service_request'], createOfficeReviewsRepository, [
    (r) => r.listQueue(['READY_FOR_ACCEPTANCE', 'WARRANTY_PENDING'], { limit: 20, offset: 40 }),
  ]],
  ['office-reviews.listExtensions', ['repair_visit'], createOfficeReviewsRepository, [
    (r) => r.listExtensions(['PENDING'], { limit: 20, offset: 0 }),
    (r) => r.listExtensions(null, { limit: 5, offset: 5 }),
  ]],
  ['service-catalog.listServices', ['service'], createServiceCatalogRepository, [
    (r) => r.listServices({ page: 1, limit: 20 }),
    (r) => r.listServices({ page: 2, limit: 10, search: 'điều hòa', category_id: '4', is_active: false }),
  ]],
  ['service-categories.listCategories', ['service_category'], createServiceCategoryRepository, [
    (r) => r.listCategories({ page: 1, limit: 20 }),
    (r) => r.listCategories({ page: 3, limit: 5, search: 'điện', is_active: true }),
  ]],
];

test('Truy vấn danh sách có phân trang: tham số gửi xuống ORM và giá trị trả về khớp snapshot', async (t) => {
  const snapshot = {};
  for (const [name, modelNames, makeRepo, runs] of CASES) {
    const calls = spyLists(t, modelNames);
    const results = [];
    for (const run of runs) results.push(await run(makeRepo(ctx)));
    for (const c of calls) assert.equal(c.options.transaction, TX, `${name}: chạy trong transaction được truyền vào`);
    snapshot[name] = { calls: calls.map((c) => ({ model: c.model, options: fp({ ...c.options, transaction: undefined }) })), results: fp(results) };
    t.mock.restoreAll();
  }
  if (process.env.UPDATE_SNAPSHOT === '1' || !existsSync(FIXTURE)) {
    writeFileSync(FIXTURE, `${JSON.stringify(snapshot, null, 2)}\n`);
    if (process.env.UPDATE_SNAPSHOT !== '1') assert.fail('Chưa có snapshot: vừa tạo fixtures/list-query-contract.json, chạy lại để so khớp');
    return;
  }
  const expected = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  for (const name of Object.keys(expected)) assert.deepEqual(snapshot[name], expected[name], name);
  assert.deepEqual(Object.keys(snapshot).sort(), Object.keys(expected).sort());
});
