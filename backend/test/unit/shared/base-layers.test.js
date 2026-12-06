// Base repository (db/base.repository.js) và base service (shared/base.service.js): không cần DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBaseRepository } from '../../../src/db/base.repository.js';
import { createBaseService } from '../../../src/shared/base.service.js';
import { bodyId } from '../../../src/shared/utils/validation.js';

// Model giả ghi lại tham số Sequelize nhận được.
function fakeContext(calls, { transaction = { id: 'tx' } } = {}) {
  const Model = {
    async findOne(o) { calls.push(['findOne', o]); return { item_id: o.where.item_id, name: 'A' }; },
    async create(fields, o) { calls.push(['create', fields, o]); return { get: () => ({ item_id: 9, ...fields }) }; },
    async update(fields, o) { calls.push(['update', fields, o]); return [1]; },
  };
  return { models: { item: Model }, options: { transaction } };
}

test('Base repository: chỉ ghi cột cho phép, tìm theo khóa + phạm vi, khóa dòng chỉ trong transaction', async () => {
  const calls = [];
  const repo = createBaseRepository(fakeContext(calls), { model: 'item', idColumn: 'item_id', writable: ['name', 'note'] });

  const created = await repo.insert({ name: 'A', note: undefined, role_id: 1, item_id: 5 });
  assert.deepEqual(calls[0][1], { name: 'A' }, 'bỏ cột lạ, khóa chính và undefined');
  assert.equal(created.item_id, 9);

  await repo.findById(3, { where: { request_id: 7 }, forUpdate: true });
  assert.deepEqual(calls[1][1].where, { request_id: 7, item_id: 3 });
  assert.equal(calls[1][1].lock, 'UPDATE');
  assert.equal(calls[1][1].raw, true);

  const updated = await repo.update(3, { name: 'B', password_hash: 'x', note: null });
  assert.deepEqual(calls[2][1], { name: 'B', note: null }, 'null vẫn ghi NULL');
  assert.deepEqual(calls[2][2].where, { item_id: 3 });
  assert.equal(updated.item_id, 3, 'đọc lại sau khi sửa');

  const noTx = [];
  const outside = createBaseRepository(fakeContext(noTx, { transaction: null }), { model: 'item', idColumn: 'item_id', writable: ['name'] });
  await assert.rejects(outside.findById(1, { forUpdate: true }), TypeError, 'khóa dòng ngoài transaction là lỗi lập trình');
  await outside.findById(1);
  assert.equal(noTx[0][1].lock, undefined, 'không xin khóa thì đọc thường');

  assert.throws(() => createBaseRepository(fakeContext([]), { model: 'missing', idColumn: 'x', writable: ['a'] }), TypeError);
  assert.throws(() => createBaseRepository(fakeContext([]), { model: 'item', idColumn: 'item_id', writable: [] }), TypeError);
});

test('Base service: đọc id trên URL, chạy transaction với repo của transaction, báo 404', async () => {
  const made = [];
  const base = createBaseService({
    transaction: (work) => work('client-1'),
    repository: (client) => { made.push(client ?? null); return { client }; },
  });

  assert.deepEqual(base.parseIds({ id: 12, recordId: '7' }, 'Invalid ID.'), { id: '12', recordId: '7' });
  assert.throws(() => base.parseIds({ id: 'abc' }, 'Invalid request ID.'), (err) =>
    err.status === 400 && err.code === 'VALIDATION_ERROR' && err.message === 'Invalid request ID.');
  assert.throws(() => base.parseIds({ id: '1', recordId: undefined }, 'Invalid ID.'), { code: 'VALIDATION_ERROR' });

  const out = await base.inTransaction(async (repo, client) => [repo.client, client]);
  assert.deepEqual(out, ['client-1', 'client-1']);
  assert.equal(base.repository().client, undefined, 'repo đọc ngoài transaction');
  assert.deepEqual(made, ['client-1', null]);

  assert.equal(base.orNotFound({ a: 1 }, 'X_NOT_FOUND', 'X').a, 1);
  assert.throws(() => base.orNotFound(null, 'X_NOT_FOUND', 'X not found.'), (err) =>
    err.status === 404 && err.code === 'X_NOT_FOUND');
});

test('bodyId dùng chung: nhận số hoặc chuỗi số -> chuỗi, chặn id sai và số vượt MAX_SAFE_INTEGER', () => {
  assert.equal(bodyId.parse(42), '42');
  assert.equal(bodyId.parse('9223372036854775807'), '9223372036854775807');
  for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2, '0', '01', 'abc', '', null]) {
    assert.equal(bodyId.safeParse(bad).success, false, `phải chặn ${String(bad)}`);
  }
});

test('Base repository (tùy chọn mới): chọn cột, kiểu khóa, tự ghi updated_at giờ DB, update không đọc lại / bỏ qua khi không có cột', async () => {
  const calls = [];
  const repo = createBaseRepository(fakeContext(calls), {
    model: 'item', idColumn: 'item_id', writable: ['name'], attributes: ['item_id', 'name'], lock: 'NO_KEY_UPDATE', touchUpdatedAt: true,
  });
  await repo.findById(3, { forUpdate: true });
  assert.deepEqual(calls[0][1].attributes, ['item_id', 'name'], 'chỉ đọc cột khai báo');
  assert.equal(calls[0][1].lock, 'NO KEY UPDATE');

  calls.length = 0;
  assert.equal(await repo.update(3, { name: 'B' }, { reread: false }), undefined);
  assert.equal(calls.length, 1, 'reread: false -> không SELECT lại');
  const [, values] = calls[0];
  assert.equal(values.name, 'B');
  assert.match(values.updated_at.val, /statement_timestamp\(\) AT TIME ZONE 'UTC'/, 'updated_at theo giờ DB');

  calls.length = 0;
  await repo.update(3, { password_hash: 'x' }, { reread: false });
  assert.equal(calls.length, 0, 'không có cột hợp lệ -> không ghi (kể cả updated_at)');

  const plain = createBaseRepository(fakeContext([]), { model: 'item', idColumn: 'item_id', writable: ['name'] });
  assert.ok(plain, 'mặc định: mọi cột, khóa UPDATE, không tự ghi updated_at');
  assert.throws(() => createBaseRepository(fakeContext([]), { model: 'item', idColumn: 'item_id', writable: ['name'], lock: 'EXCLUSIVE' }), TypeError);
});

test('Base repository chỉ đọc: không khai writable thì findById được, insert / update báo lỗi', async () => {
  const calls = [];
  const repo = createBaseRepository(fakeContext(calls), { model: 'item', idColumn: 'item_id', attributes: ['item_id'] });
  await repo.findById(1);
  assert.equal(calls.length, 1);
  await assert.rejects(repo.insert({ name: 'A' }), TypeError);
  await assert.rejects(repo.update(1, { name: 'A' }), TypeError);
  assert.equal(calls.length, 1, 'không ghi gì');
});

test('Base repository findPage: tính offset từ page (hoặc nhận offset), truyền nguyên truy vấn, raw / object thường, trả { rows, count }', async () => {
  const calls = [];
  const instances = [{ get: ({ plain }) => (plain ? { item_id: 1, tags: [{ tag: 'a' }] } : null) }];
  const Model = { async findAndCountAll(o) { calls.push(o); return { rows: o.raw ? [{ item_id: 2 }] : instances, count: 7 }; } };
  const repo = createBaseRepository({ models: { item: Model }, options: { transaction: 'tx' } }, { model: 'item', idColumn: 'item_id' });

  const raw = await repo.findPage({ page: 3, limit: 10, where: { a: 1 }, order: [['item_id', 'DESC']], raw: true });
  assert.deepEqual(calls[0], { transaction: 'tx', where: { a: 1 }, order: [['item_id', 'DESC']], raw: true, limit: 10, offset: 20 });
  assert.deepEqual(raw, { rows: [{ item_id: 2 }], count: 7 });

  const plain = await repo.findPage({ limit: 5, offset: 15, include: ['x'], distinct: true });
  assert.equal(calls[1].offset, 15, 'nhận offset có sẵn');
  assert.equal(calls[1].distinct, true);
  assert.deepEqual(plain.rows, [{ item_id: 1, tags: [{ tag: 'a' }] }], 'object thường, giữ mảng hasMany');
});

test('Base repository count / exists / deleteById / deleteWhere / softDelete / restore', async () => {
  const calls = [];
  const Model = {
    async count(o) { calls.push(['count', o]); return o.where.empty ? 0 : 3; },
    async destroy(o) { calls.push(['destroy', o]); return 1; },
    async update(v, o) { calls.push(['update', v, o]); return [1]; },
  };
  const ctx = { models: { item: Model }, options: { transaction: 'tx' } };
  const repo = createBaseRepository(ctx, { model: 'item', idColumn: 'item_id', writable: ['name'], activeColumn: 'is_active', touchUpdatedAt: true });

  assert.equal(await repo.count({ owner_id: 5 }), 3);
  assert.deepEqual(calls[0][1], { transaction: 'tx', where: { owner_id: 5 } });
  await repo.count({ a: 1 }, { include: ['x'], distinct: true });
  assert.deepEqual([calls[1][1].include, calls[1][1].distinct], [['x'], true], 'truyền include / distinct');
  assert.equal(await repo.exists({ a: 1 }), true);
  assert.equal(await repo.exists({ empty: true }), false);

  calls.length = 0;
  assert.equal(await repo.deleteById(9, { where: { owner_id: 5 } }), 1);
  assert.deepEqual(calls[0][1], { transaction: 'tx', where: { owner_id: 5, item_id: 9 } }, 'xóa theo id + phạm vi');
  assert.equal(await repo.deleteWhere({ owner_id: 5 }), 1);
  await assert.rejects(repo.deleteWhere({}), TypeError, 'không cho xóa cả bảng');
  await assert.rejects(repo.deleteWhere(undefined), TypeError);

  calls.length = 0;
  assert.equal(await repo.softDelete(9), 1);
  assert.equal(calls[0][1].is_active, false);
  assert.match(calls[0][1].updated_at.val, /statement_timestamp/);
  assert.deepEqual(calls[0][2].where, { item_id: 9 });
  await repo.restore(9);
  assert.equal(calls[1][1].is_active, true);

  const noFlag = createBaseRepository(ctx, { model: 'item', idColumn: 'item_id', writable: ['name'] });
  await assert.rejects(noFlag.softDelete(1), TypeError, 'chưa khai activeColumn');
  const readOnly = createBaseRepository(ctx, { model: 'item', idColumn: 'item_id' });
  assert.equal(await readOnly.count({ a: 1 }), 3, 'repo chỉ đọc vẫn đếm được');
  await assert.rejects(readOnly.deleteById(1), TypeError, 'repo chỉ đọc không được xóa');
});

test('Base repository insertMany / updateWhere: lọc cột ghi, mảng rỗng / where rỗng không ghi', async () => {
  const calls = [];
  const Model = {
    async bulkCreate(rows, o) { calls.push(['bulkCreate', rows, o]); return rows; },
    async update(v, o) { calls.push(['update', v, o]); return [4]; },
  };
  const ctx = { models: { item: Model }, options: { transaction: 'tx' } };
  const repo = createBaseRepository(ctx, { model: 'item', idColumn: 'item_id', writable: ['name', 'note'] });

  assert.equal(await repo.insertMany([{ name: 'A', hacker: 1 }, { name: 'B', note: null, item_id: 9 }]), 2);
  assert.deepEqual(calls[0][1], [{ name: 'A' }, { name: 'B', note: null }], 'bỏ cột lạ ở từng dòng, giữ null');
  assert.equal(calls[0][2].transaction, 'tx');
  assert.equal(await repo.insertMany([]), 0);
  assert.equal(calls.length, 1, 'mảng rỗng không ghi');

  calls.length = 0;
  assert.equal(await repo.updateWhere({ owner_id: 5, done: false }, { note: 'x', password: 'no' }), 4);
  assert.deepEqual(calls[0][1], { note: 'x' });
  assert.deepEqual(calls[0][2].where, { owner_id: 5, done: false });
  assert.equal(await repo.updateWhere({ owner_id: 5 }, { password: 'no' }), 0, 'không có cột hợp lệ -> không ghi');
  await assert.rejects(repo.updateWhere({}, { note: 'x' }), TypeError, 'không cho sửa cả bảng');
  assert.equal(calls.length, 1);

  const readOnly = createBaseRepository(ctx, { model: 'item', idColumn: 'item_id' });
  await assert.rejects(readOnly.insertMany([{ name: 'A' }]), TypeError);
  await assert.rejects(readOnly.updateWhere({ a: 1 }, { name: 'A' }), TypeError);
});
