// Hợp đồng các thao tác đếm / kiểm tồn tại / xóa của repository, trước / sau khi chuyển sang base (count, exists, deleteById, deleteWhere).
// Snapshot như list-query-contract: chặn count / destroy / update của model THẬT, ghi dấu vân tay tham số + giá trị trả.
// UPDATE_SNAPSHOT=1 ghi lại fixtures/repo-ops-contract.json (chỉ khi CỐ Ý đổi truy vấn).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { Sequelize, Op } from 'sequelize';
import { getModels } from '../src/db/sequelize.models.js';
import { createNotificationsRepository } from '../src/modules/notifications/notifications.repository.js';
import { createUploadsRepository } from '../src/modules/uploads/uploads.repository.js';
import { createRoleRepository } from '../src/modules/roles/role.repository.js';
import { createServiceCatalogRepository } from '../src/modules/service-catalog/service-catalog.repository.js';
import { createServiceCategoryRepository } from '../src/modules/service-categories/service-category.repository.js';
import { createLoyaltyRepository } from '../src/modules/loyalty/loyalty.repository.js';
import { createOfficeReviewsRepository } from '../src/modules/office-reviews/office-reviews.repository.js';
import { createMaterialWarrantyRepository } from '../src/modules/material-warranties/material-warranties.repository.js';

const FIXTURE = new URL('./fixtures/repo-ops-contract.json', import.meta.url);
const database = new Sequelize('postgres://contract:contract@127.0.0.1:1/contract', { logging: false });
const models = getModels(database);
const TX = { id: 'tx' };
const ctx = { sequelize: database, transaction: TX };
const OPS = new Map(Object.entries(Op).map(([key, symbol]) => [symbol, `Op.${key}`]));

function fp(value) {
  if (value === undefined) return '<undefined>';
  if (value === TX) return '<TX>';
  if (Array.isArray(value)) return value.map(fp);
  if (typeof value === 'function') return value.name ? `Model:${value.name}` : '<fn>';
  if (typeof value === 'symbol') return OPS.get(value) ?? String(value);
  if (value instanceof Date) return '<Date>';
  if (value && typeof value === 'object') {
    const keys = Reflect.ownKeys(value).filter((k) => value[k] !== undefined)
      .map((k) => [typeof k === 'symbol' ? (OPS.get(k) ?? String(k)) : k, value[k]]);
    return { _type: value.constructor?.name ?? 'Object', ...Object.fromEntries(keys.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, fp(v)])) };
  }
  return value;
}

// count trả state.count (đổi được giữa các lần gọi), destroy trả 2, update trả [1].
function spyOps(t, state) {
  const calls = [];
  for (const name of ['notification', 'attachment', 'role', 'service', 'service_category', 'customer_voucher', 'repair_visit', 'material_warranty']) {
    const Model = models[name];
    t.mock.method(Model, 'count', async (o) => { calls.push({ model: name, op: 'count', o }); return state.count; });
    t.mock.method(Model, 'destroy', async (o) => { calls.push({ model: name, op: 'destroy', o }); return 2; });
    t.mock.method(Model, 'update', async (v, o) => { calls.push({ model: name, op: 'update', v, o }); return [1]; });
    t.mock.method(Model, 'bulkCreate', async (v, o) => { calls.push({ model: name, op: 'bulkCreate', v, o }); return v; });
  }
  return calls;
}

// [tên, tạo repo, các lần gọi (state.count đặt trước mỗi lần)]
const CASES = [
  ['notifications.countUnread', createNotificationsRepository, [[4, (r) => r.countUnread('5')]]],
  ['notifications.markRead', createNotificationsRepository, [[1, (r) => r.markRead('9', '5')], [0, (r) => r.markRead('9', '6')]]],
  ['notifications.deleteOne', createNotificationsRepository, [[0, (r) => r.deleteOne('9', '5')]]],
  ['notifications.deleteMany', createNotificationsRepository, [[0, (r) => r.deleteMany('5')], [0, (r) => r.deleteMany('5', { readOnly: true })]]],
  ['uploads.countAttachments', createUploadsRepository, [[3, (r) => r.countAttachments({ requestId: '7' })], [3, (r) => r.countAttachments({ visitId: '8' })]]],
  ['uploads.deleteAttachment', createUploadsRepository, [[0, (r) => r.deleteAttachment('4')]]],
  ['roles.deleteRole', createRoleRepository, [[0, (r) => r.deleteRole('2')]]],
  ['service-catalog.existsServiceName', createServiceCatalogRepository, [
    [1, (r) => r.existsServiceName('4', '  Sửa Tivi ')], [0, (r) => r.existsServiceName('4', 'Sửa tivi', '9')]]],
  ['service-categories.existsCategoryName', createServiceCategoryRepository, [
    [2, (r) => r.existsCategoryName(' Điện ')], [0, (r) => r.existsCategoryName('Điện', '3')]]],
  ['notifications.markAllRead', createNotificationsRepository, [[0, (r) => r.markAllRead('5')]]],
  ['notifications.insertMany', createNotificationsRepository, [[0, (r) => r.insertMany([
    { recipient_id: '5', notification_type: 'X', title: 'T', body: 'B', icon: 'i', request_id: '7' },
    { recipient_id: '6', notification_type: 'X', title: 'T', body: 'B', icon: null, request_id: null }])], [0, (r) => r.insertMany([])]]],
  ['office-reviews.cancelScheduledVisits', createOfficeReviewsRepository, [[0, (r) => r.cancelScheduledVisits('7')]]],
  ['material-warranties.insertPending', createMaterialWarrantyRepository, [[0, (r) => r.insertPending([
    { request_id: '7', quotation_item_id: '8', material_id: '9', serial_number: 'SN1', external_warranty_code: null, warranty_days: 90 },
    { request_id: '7', quotation_item_id: '10', material_id: null, serial_number: null, external_warranty_code: 'EXT', warranty_days: 30 }])],
    [0, (r) => r.insertPending([])]]],
  ['loyalty.walletCodeExists', createLoyaltyRepository, [[1, (r) => r.walletCodeExists('DIEM20KAAA')], [0, (r) => r.walletCodeExists('DIEM20KBBB')]]],
];

test('Đếm / kiểm tồn tại / xóa: tham số gửi xuống ORM và giá trị trả về khớp snapshot', async (t) => {
  const snapshot = {};
  for (const [name, makeRepo, runs] of CASES) {
    const state = { count: 0 };
    const calls = spyOps(t, state);
    const results = [];
    for (const [count, run] of runs) { state.count = count; results.push(await run(makeRepo(ctx))); }
    for (const c of calls) assert.equal(c.o.transaction, TX, `${name}: chạy trong transaction được truyền vào`);
    snapshot[name] = {
      calls: calls.map((c) => ({ model: c.model, op: c.op, ...(c.v ? { values: fp(c.v) } : {}), options: fp({ ...c.o, transaction: undefined }) })),
      results: fp(results),
    };
    t.mock.restoreAll();
  }
  if (process.env.UPDATE_SNAPSHOT === '1' || !existsSync(FIXTURE)) {
    writeFileSync(FIXTURE, `${JSON.stringify(snapshot, null, 2)}\n`);
    if (process.env.UPDATE_SNAPSHOT !== '1') assert.fail('Chưa có snapshot: vừa tạo fixtures/repo-ops-contract.json, chạy lại để so khớp');
    return;
  }
  const expected = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  for (const name of Object.keys(expected)) assert.deepEqual(snapshot[name], expected[name], name);
  assert.deepEqual(Object.keys(snapshot).sort(), Object.keys(expected).sort());
});
