// Hồi quy: server.js nạp config/connections.js; file này từng đặt lại parser TIMESTAMP (OID 1114) thành chuỗi,
// làm Sequelize hiểu giờ theo múi giờ máy (máy +07 lệch 7 tiếng). Cột TIMESTAMP phải luôn đọc ra theo UTC.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import '../../../src/config/connections.js';

test('Sau khi nạp connections.js, TIMESTAMP (không múi giờ) vẫn đọc theo UTC', () => {
  const parse = pg.types.getTypeParser(1114);
  const value = parse('2026-11-12 09:02:00');
  assert.ok(value instanceof Date, 'phải là Date, không phải chuỗi');
  assert.equal(value.toISOString(), '2026-11-12T09:02:00.000Z');
  // Cột DATE vẫn giữ chuỗi YYYY-MM-DD.
  assert.equal(pg.types.getTypeParser(1082)('2026-11-12'), '2026-11-12');
});
