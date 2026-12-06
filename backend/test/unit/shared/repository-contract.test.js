// Hợp đồng mức repository của các hàm CRUD sẽ chuyển sang base repository (kế hoạch nâng cấp base, 25/11/2026).
// Dùng model Sequelize THẬT (không kết nối DB), chặn findOne / create / update để ghi lại tham số gửi xuống ORM,
// rồi kiểm theo Ý NGHĨA (cột đọc, cột ghi, kiểu khóa, giá trị trả, số truy vấn) — viết khác đi mà cùng nghĩa vẫn pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Sequelize, Utils } from 'sequelize';
import { getModels } from '../../../src/db/sequelize.models.js';
import { createMaterialWarrantyRepository } from '../../../src/modules/material-warranties/material-warranties.repository.js';
import { createServiceCategoryRepository } from '../../../src/modules/service-categories/service-category.repository.js';
import { createRoleRepository } from '../../../src/modules/roles/role.repository.js';
import { createUploadsRepository } from '../../../src/modules/uploads/uploads.repository.js';
import { createOfficeReviewsRepository } from '../../../src/modules/office-reviews/office-reviews.repository.js';

// Sequelize không kết nối (chỉ để định nghĩa model); mọi truy vấn đều bị chặn bên dưới.
const database = new Sequelize('postgres://contract:contract@127.0.0.1:1/contract', { logging: false });
const models = getModels(database);
const TX = { id: 'tx' };
const inTx = { sequelize: database, transaction: TX };
const noTx = { sequelize: database };

// Chặn findOne / create / update của các model, ghi lại [model, hàm, tham số].
function spy(t, modelNames, { row = {} } = {}) {
  const calls = [];
  for (const name of modelNames) {
    const Model = models[name];
    t.mock.method(Model, 'findOne', async (o) => { calls.push([name, 'findOne', o]); return typeof row === 'function' ? row(name, o) : row; });
    t.mock.method(Model, 'create', async (values, o) => {
      calls.push([name, 'create', values, o]);
      const created = { ...values, [Model.primaryKeyAttribute]: 9 };
      return { ...created, get: () => ({ ...created }) };
    });
    t.mock.method(Model, 'update', async (values, o) => { calls.push([name, 'update', values, o]); return [1]; });
  }
  return calls;
}
// Kiểu khóa thực tế mà PostgreSQL nhận: true / 'UPDATE' -> 'UPDATE'; { level } -> level; không khóa -> null.
const lockOf = (o) => (o.lock === true ? 'UPDATE' : (o.lock?.level ?? o.lock ?? null));
// Cột thực sự được ghi: có giá trị (khác undefined) và nằm trong options.fields nếu có.
const written = (values, o = {}) => Object.keys(values).filter((k) => values[k] !== undefined && (!o.fields || o.fields.includes(k))).sort();
// updated_at được đặt theo giờ DB (literal statement_timestamp) chứ không phải giờ máy app.
const isDbNow = (v) => v instanceof Utils.Literal && /statement_timestamp\(\)/.test(v.val);

test('material-warranties: findById theo id + đúng đơn, khóa UPDATE chỉ khi yêu cầu; update ghi cột cho phép + updated_at, đọc lại; insert bỏ cột lạ', async (t) => {
  const calls = spy(t, ['material_warranty'], { row: { material_warranty_id: 5, request_id: 7 } });
  const repo = createMaterialWarrantyRepository(inTx);

  await repo.findById(5, 7, { forUpdate: true });
  assert.deepEqual(calls[0][2].where, { request_id: 7, material_warranty_id: 5 });
  assert.equal(lockOf(calls[0][2]), 'UPDATE');
  assert.equal(calls[0][2].transaction, TX);
  await repo.findById(5, 7);
  assert.equal(lockOf(calls[1][2]), null);

  calls.length = 0;
  const updated = await repo.update(5, { warranty_status: 'VOID', status_reason: 'x', password: 'no' });
  const [, , values, o] = calls.find((c) => c[1] === 'update');
  assert.deepEqual(o.where, { material_warranty_id: 5 });
  assert.deepEqual(written(values, o), ['status_reason', 'updated_at', 'warranty_status'], 'bỏ cột lạ, có updated_at');
  assert.ok(values.updated_at, 'luôn ghi updated_at');
  assert.equal(updated.material_warranty_id, 5, 'đọc lại sau khi sửa');

  calls.length = 0;
  const created = await repo.insert({ request_id: 7, warranty_status: 'ACTIVE', hacker: 1 });
  assert.deepEqual(written(calls[0][2], calls[0][3]), ['request_id', 'warranty_status']);
  assert.equal(created.material_warranty_id, 9);
});

test('service-categories: findCategoryById khóa NO KEY UPDATE (cần transaction); insert trả id chuỗi; update chỉ cột được truyền + updated_at giờ DB, không đọc lại', async (t) => {
  const calls = spy(t, ['service_category'], { row: { category_id: 3 } });
  const repo = createServiceCategoryRepository(inTx);

  await repo.findCategoryById(3, { forUpdate: true });
  assert.deepEqual(calls[0][2].where, { category_id: 3 });
  assert.equal(lockOf(calls[0][2]), 'NO KEY UPDATE');
  assert.equal(calls[0][2].attributes, undefined, 'đọc mọi cột');
  await repo.findCategoryById(3);
  assert.equal(lockOf(calls[1][2]), null);
  // Bên gọi luôn await: lỗi đồng bộ hay promise bị từ chối đều là "await thì ném TypeError".
  await assert.rejects(async () => createServiceCategoryRepository(noTx).findCategoryById(3, { forUpdate: true }), TypeError);

  calls.length = 0;
  const id = await repo.insertCategory({ category_name: 'Điện', is_active: true, category_id: 99, extra: 1 });
  assert.equal(id, '9');
  assert.deepEqual(written(calls[0][2], calls[0][3]), ['category_name', 'is_active']);

  calls.length = 0;
  assert.equal(await repo.updateCategory(3, { category_name: 'Nước', icon: undefined, extra: 1 }), undefined);
  assert.equal(calls.length, 1, 'chỉ 1 lệnh UPDATE, không SELECT đọc lại');
  const [, , values, o] = calls[0];
  assert.deepEqual(o.where, { category_id: 3 });
  assert.deepEqual(written(values, o), ['category_name', 'updated_at']);
  assert.ok(isDbNow(values.updated_at));
  calls.length = 0;
  await repo.updateCategory(3, {});
  assert.equal(calls.length, 0, 'không có cột nào thì không ghi');
});

test('roles: findRoleById đọc đúng 5 cột, khóa UPDATE khi yêu cầu; insertRole luôn is_internal, trả id chuỗi; updateRole chỉ tên / mô tả, không đọc lại', async (t) => {
  const calls = spy(t, ['role'], { row: { role_id: 2 } });
  const repo = createRoleRepository(inTx);

  await repo.findRoleById(2, { forUpdate: true });
  assert.deepEqual(calls[0][2].where, { role_id: 2 });
  assert.deepEqual(calls[0][2].attributes, ['role_id', 'role_code', 'role_name', 'description', 'is_internal']);
  assert.equal(lockOf(calls[0][2]), 'UPDATE');
  await repo.findRoleById(2);
  assert.equal(lockOf(calls[1][2]), null);

  calls.length = 0;
  assert.equal(await repo.insertRole({ roleCode: 'QA', roleName: 'Kiểm thử', description: null }), '9');
  assert.deepEqual(written(calls[0][2], calls[0][3]), ['description', 'is_internal', 'role_code', 'role_name']);
  assert.equal(calls[0][2].is_internal, true);

  calls.length = 0;
  assert.equal(await repo.updateRole(2, { roleName: 'Mới' }), undefined);
  assert.equal(calls.length, 1, 'không đọc lại');
  assert.deepEqual(written(calls[0][2], calls[0][3]), ['role_name'], 'role_code không bao giờ bị sửa');
  assert.deepEqual(calls[0][3].where, { role_id: 2 });
});

const ATTACHMENT_FIELDS = ['attachment_id', 'request_id', 'visit_id', 'uploaded_by', 'evidence_type', 'original_file_name',
  'storage_reference', 'mime_type', 'file_size', 'description', 'uploaded_at', 'procedure_step_id'];

test('uploads: findAttachmentById đọc đúng 12 cột; insertAttachment trả đúng 12 cột (thiếu -> null); updateDescription chỉ ghi mô tả, không đọc lại', async (t) => {
  const calls = spy(t, ['attachment'], { row: { attachment_id: 4 } });
  const repo = createUploadsRepository(inTx);

  await repo.findAttachmentById(4);
  assert.deepEqual(calls[0][2].where, { attachment_id: 4 });
  assert.deepEqual(calls[0][2].attributes, ATTACHMENT_FIELDS);
  assert.equal(lockOf(calls[0][2]), null);

  calls.length = 0;
  // Đúng 9 cột mà uploads.service truyền khi tải ảnh (có cả giá trị null).
  const input = { request_id: 7, visit_id: null, evidence_type: null, uploaded_by: 3, original_file_name: 'a.jpg',
    storage_reference: 'a/b.webp', mime_type: 'image/webp', file_size: 1024, description: null };
  const created = await repo.insertAttachment(input);
  assert.deepEqual(Object.keys(created), ATTACHMENT_FIELDS);
  assert.equal(created.attachment_id, 9);
  assert.equal(created.visit_id, null);
  assert.equal(created.procedure_step_id, null, 'cột không truyền -> null');
  assert.deepEqual(written(calls[0][2], calls[0][3]), Object.keys(input).sort(), 'không làm rơi cột nào khi thêm ảnh');

  calls.length = 0;
  assert.equal(await repo.updateDescription(4, 'Ảnh mặt trước'), undefined);
  assert.equal(calls.length, 1);
  assert.deepEqual(written(calls[0][2], calls[0][3]), ['description']);
  assert.deepEqual(calls[0][3].where, { attachment_id: 4 });
});

test('office-reviews: findRequest đọc đúng 12 cột (không SĐT / địa chỉ), khóa UPDATE khi yêu cầu; updateVisit ghi đúng cột truyền vào, không đọc lại', async (t) => {
  const calls = spy(t, ['service_request', 'repair_visit'], { row: { request_id: 7 } });
  const repo = createOfficeReviewsRepository(inTx);

  await repo.findRequest(7, { forUpdate: true });
  assert.deepEqual(calls[0][2].where, { request_id: 7 });
  assert.deepEqual(calls[0][2].attributes, ['request_id', 'request_code', 'customer_id', 'request_type', 'request_status',
    'original_request_id', 'warranty_days', 'warranty_start_date', 'warranty_end_date',
    // Bảo hành 2 giai đoạn: giai đoạn 2 của đơn gốc (duyệt trong giai đoạn 2 không phải ngoại lệ).
    'membership_tier_code', 'membership_support_days', 'membership_support_end_date']);
  assert.equal(lockOf(calls[0][2]), 'UPDATE');
  await repo.findRequest(7);
  assert.equal(lockOf(calls[1][2]), null);

  calls.length = 0;
  // Các cột mà office-reviews.service thực sự truyền khi duyệt / từ chối gia hạn.
  const fields = { scheduled_end: new Date('2026-12-01T05:00:00Z'), extension_status: 'APPROVED', extension_decided_by: 3,
    extension_decided_at: new Date('2026-11-25T05:00:00Z'), extension_decision_notes: null };
  assert.equal(await repo.updateVisit(11, fields), undefined);
  assert.equal(calls.length, 1, 'không đọc lại');
  assert.equal(calls[0][0], 'repair_visit');
  assert.deepEqual(written(calls[0][2], calls[0][3]), Object.keys(fields).sort(), 'không làm rơi cột nào (kể cả null)');
  assert.deepEqual(calls[0][3].where, { visit_id: 11 });
});
