// Helper dùng chung trong shared/utils: lỗi ràng buộc DB, làm sạch văn bản, phân trang, ngày giờ, handler route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { z } from 'zod';
import { isForeignKeyViolation, isUniqueViolation, sqlState } from '../src/shared/utils/db-errors.js';
import { sanitizeOrNull } from '../src/shared/utils/security.js';
import { isoDateTime, pageFields, ymdDate } from '../src/shared/utils/validation.js';
import { isoOrNull } from '../src/shared/utils/format.js';
import { ok } from '../src/shared/utils/response.js';

test('Lỗi ràng buộc DB: nhận mọi dạng lỗi mà các service cũ từng bắt (parent / original / code / tên lỗi Sequelize)', () => {
  for (const error of [{ parent: { code: '23505' } }, { original: { code: '23505' } }, { code: '23505' }, { name: 'SequelizeUniqueConstraintError' }]) {
    assert.equal(isUniqueViolation(error), true, JSON.stringify(error));
    assert.equal(isForeignKeyViolation(error), false);
  }
  for (const error of [{ parent: { code: '23503' } }, { original: { code: '23503' } }, { code: '23503' }, { name: 'SequelizeForeignKeyConstraintError' }]) {
    assert.equal(isForeignKeyViolation(error), true, JSON.stringify(error));
    assert.equal(isUniqueViolation(error), false);
  }
  assert.equal(sqlState({ parent: { code: '23514' } }), '23514');
  assert.equal(sqlState({ code: 'SHIFT_IN_USE' }), undefined, 'mã lỗi nghiệp vụ không phải SQLSTATE');
  for (const error of [undefined, null, new Error('x'), { code: 'ECONNREFUSED' }]) {
    assert.equal(isUniqueViolation(error), false);
    assert.equal(isForeignKeyViolation(error), false);
  }
});

test('sanitizeOrNull: rỗng -> null, có nội dung thì bỏ script', () => {
  for (const empty of ['', null, undefined]) assert.equal(sanitizeOrNull(empty), null);
  assert.equal(sanitizeOrNull('Đi muộn<script>alert(1)</script>'), 'Đi muộn');
  assert.deepEqual(['a', ''].map(sanitizeOrNull), ['a', null], 'dùng được với .map');
});

// Đúng các chuỗi schema phân trang trước khi gom về pageFields.
const OLD_PAGINATION = [
  [{}, z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) })],
  [{ defaultLimit: 50 }, z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) })],
  [{ maxLimit: 50 }, z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(50).default(20) })],
  [{ maxPage: 1000000 }, z.object({ page: z.coerce.number().int().min(1).max(1000000).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) })],
  [{ maxPage: 1000, maxLimit: 20, defaultLimit: 10 }, z.object({ page: z.coerce.number().int().min(1).max(1000).default(1), limit: z.coerce.number().int().min(1).max(20).default(10) })],
];
const QUERIES = [{}, { page: '2' }, { page: '0' }, { page: '1.5' }, { page: 'abc' }, { page: '1000001' }, { page: '1001' },
  { limit: '20' }, { limit: '21' }, { limit: '50' }, { limit: '51' }, { limit: '100' }, { limit: '101' }, { limit: '0' }, { page: '3', limit: '10' }];

test('pageFields: cho đúng kết quả và lỗi như các schema phân trang cũ', () => {
  for (const [opts, old] of OLD_PAGINATION) {
    const next = z.object(pageFields(opts));
    for (const query of QUERIES) {
      const a = old.safeParse(query);
      const b = next.safeParse(query);
      assert.equal(b.success, a.success, `${JSON.stringify(opts)} ${JSON.stringify(query)}`);
      if (a.success) assert.deepEqual(b.data, a.data);
      else assert.deepEqual(b.error.issues, a.error.issues);
    }
  }
});

test('isoDateTime / ymdDate: nhận ISO có hoặc không múi giờ; ngày phải có thật trên lịch', () => {
  for (const v of ['2026-12-01T09:00:00+07:00', '2026-12-01T02:00:00Z', '2026-12-01T02:00:00.000Z']) assert.equal(isoDateTime.safeParse(v).success, true, v);
  for (const v of ['2026-12-01 09:00', '2026-12-01', 'abc']) assert.equal(isoDateTime.safeParse(v).success, false, v);
  assert.equal(ymdDate.safeParse('2026-02-28').success, true);
  const bad = ymdDate.safeParse('2026-02-30');
  assert.equal(bad.success, false);
  assert.equal(bad.error.issues[0].message, 'Ngày phải có định dạng YYYY-MM-DD.');
});

test('isoOrNull: rỗng -> null, Date / chuỗi -> ISO', () => {
  for (const empty of [null, undefined, '']) assert.equal(isoOrNull(empty), null);
  assert.equal(isoOrNull(new Date('2026-12-01T02:00:00Z')), '2026-12-01T02:00:00.000Z');
  assert.equal(isoOrNull('2026-12-01T09:00:00+07:00'), '2026-12-01T02:00:00.000Z');
});

test('ok: trả envelope success với status / code / message; lỗi chuyển sang error middleware', async () => {
  const app = express();
  app.get('/a', ok('THING_LOADED', 'Thing loaded.', async (req) => ({ q: req.query.q })));
  app.post('/b', ok('THING_CREATED', 'Thing created.', async () => ({ id: 1 }), 201));
  app.get('/c', ok('X', 'X.', async () => { throw new Error('boom'); }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const a = await fetch(`${base}/a?q=1`);
    assert.equal(a.status, 200);
    assert.deepEqual(await a.json(), { success: true, code: 'THING_LOADED', message: 'Thing loaded.', data: { q: '1' } });
    const b = await fetch(`${base}/b`, { method: 'POST' });
    assert.equal(b.status, 201);
    assert.equal((await b.json()).code, 'THING_CREATED');
    const c = await fetch(`${base}/c`);
    assert.deepEqual([c.status, (await c.json()).error], [500, 'boom']);
  } finally {
    server.close();
  }
});

test('toId: số an toàn -> number, BIGINT lớn -> chuỗi, không có giá trị -> null', async () => {
  const { toId } = await import('../src/shared/utils/format.js');
  assert.equal(toId(5), 5);
  assert.equal(toId('42'), 42);
  assert.equal(toId('9223372036854775807'), '9223372036854775807', 'không mất chính xác');
  assert.equal(toId(null), null);
  assert.equal(toId(undefined), null);
  assert.deepEqual([1, null, '2'].map(toId), [1, null, 2], 'dùng được với .map');
});

test('ID_PATTERN / parseOrThrow: một định dạng id; lỗi ở gốc schema lấy trường dự phòng (kể cả chuỗi rỗng)', async () => {
  const { ID_PATTERN, parseOrThrow } = await import('../src/shared/utils/validation.js');
  for (const ok of ['1', '42', '9223372036854775807']) assert.equal(ID_PATTERN.test(ok), true, ok);
  for (const bad of ['0', '01', '-1', '1.5', 'abc', '', '12345678901234567890']) assert.equal(ID_PATTERN.test(bad), false, bad);
  const schema = z.object({ a: z.string().optional() }).refine((v) => v.a, { message: 'Need a.' });
  const fieldOf = (fallback) => {
    try { parseOrThrow(schema, {}, 'Invalid data.', fallback); } catch (e) { return [e.status, e.code, e.message, e.details[0].field]; }
    return null;
  };
  assert.deepEqual(fieldOf(''), [400, 'VALIDATION_ERROR', 'Invalid data.', ''], 'giữ field "" như parse tự viết cũ');
  assert.deepEqual(fieldOf('query')[3], 'query');
});

test('pageMeta: luôn đủ page / limit / total / totalPages; rỗng vẫn là 1 trang; total chuỗi (COUNT của Postgres) đổi sang số', async () => {
  const { pageMeta } = await import('../src/shared/utils/response.js');
  assert.deepEqual(pageMeta({ page: 1, limit: 20 }, 0), { page: 1, limit: 20, total: 0, totalPages: 1 });
  assert.deepEqual(pageMeta({ page: 2, limit: 20 }, 21), { page: 2, limit: 20, total: 21, totalPages: 2 });
  assert.deepEqual(pageMeta({ page: 1, limit: 20, status: 'X' }, '40'), { page: 1, limit: 20, total: 40, totalPages: 2 }, 'bỏ trường lọc khác');
});

test('parseQuery / onUniqueViolation: đọc query với message + trường mặc định; chỉ đổi lỗi trùng, lỗi khác giữ nguyên', async () => {
  const { parseQuery } = await import('../src/shared/utils/validation.js');
  const { onUniqueViolation } = await import('../src/shared/utils/db-errors.js');
  const { createBaseService } = await import('../src/shared/base.service.js');
  const schema = z.object({ page: z.coerce.number().int().min(1) }).strict();
  assert.deepEqual(parseQuery(schema, { page: '2' }), { page: 2 });
  assert.throws(() => parseQuery(schema, undefined), { status: 400 }, 'query rỗng -> {} rồi mới kiểm');
  assert.throws(() => parseQuery(schema, { x: 1 }), { status: 400, code: 'VALIDATION_ERROR', message: 'Tham số không hợp lệ.' });
  assert.throws(() => parseQuery(schema, { x: 1 }, 'Invalid report period.'), { message: 'Invalid report period.' });
  assert.throws(() => parseQuery(z.object({ page: z.string() }), null), (e) => e.details[0].field === 'page');

  const conflict = () => Object.assign(new Error('Conflict'), { status: 409 });
  assert.equal(await onUniqueViolation(async () => 'ok', conflict), 'ok');
  await assert.rejects(onUniqueViolation(async () => { throw Object.assign(new Error('dup'), { parent: { code: '23505' } }); }, conflict), { status: 409 });
  await assert.rejects(onUniqueViolation(async () => { throw new Error('db down'); }, conflict), { message: 'db down' });

  const base = createBaseService({ repository: () => ({}) });
  assert.equal(base.parseQuery, parseQuery, 'base service dùng đúng hàm gốc');
  assert.equal(base.onUnique, onUniqueViolation);
});
