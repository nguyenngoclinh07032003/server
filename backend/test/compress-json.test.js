// Middleware nén JSON (shared/middlewares/compress-json.js): chọn br/gzip theo Accept-Encoding, giải nén ra đúng
// JSON gốc, không nén khi nhỏ / HEAD / 304 / no-transform / không phải JSON, và app thật vẫn chạy qua createApp.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { once } from 'node:events';
import express from 'express';
import { compressJson, pickEncoding } from '../src/shared/middlewares/compress-json.js';
import { createApp } from '../src/app.js';

const big = { items: Array.from({ length: 200 }, (_, i) => ({ request_code: `REQ-${i}`, status_label: 'Đang sửa chữa', note: 'Máy lạnh không lạnh' })) };

function rawGet(port, path, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function start() {
  const app = express();
  app.use(compressJson());
  app.get('/big', (_req, res) => res.json(big));
  app.get('/small', (_req, res) => res.json({ ok: true }));
  app.get('/no-transform', (_req, res) => res.set('Cache-Control', 'no-transform').json(big));
  app.get('/text', (_req, res) => res.type('text/plain').send('x'.repeat(5000)));
  app.get('/created', (_req, res) => res.status(201).json(big));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, port: server.address().port };
}

test('pickEncoding: ưu tiên br, rồi gzip; q=0 là từ chối; * áp cho kiểu không nêu tên', () => {
  assert.equal(pickEncoding('gzip, deflate, br'), 'br');
  assert.equal(pickEncoding('gzip, deflate'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip;q=0.5'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip;q=0'), null);
  assert.equal(pickEncoding('*'), 'br');
  assert.equal(pickEncoding('*;q=0, gzip'), 'gzip');
  assert.equal(pickEncoding('identity'), null);
  assert.equal(pickEncoding(''), null);
  assert.equal(pickEncoding(undefined), null);
  assert.equal(pickEncoding('GZIP'), 'gzip');
});

test('compressJson: nén br / gzip, giải nén ra đúng JSON, Content-Length đúng, có Vary', async () => {
  const { server, port } = await start();
  try {
    const plain = Buffer.from(JSON.stringify(big));
    const br = await rawGet(port, '/big', { 'Accept-Encoding': 'gzip, deflate, br' });
    assert.equal(br.headers['content-encoding'], 'br');
    assert.match(br.headers.vary, /Accept-Encoding/);
    assert.equal(Number(br.headers['content-length']), br.body.length);
    assert.ok(br.body.length < plain.length / 5, `nén còn ${br.body.length}/${plain.length} byte`);
    assert.deepEqual(JSON.parse(zlib.brotliDecompressSync(br.body)), big);
    assert.ok(br.headers.etag, 'vẫn có ETag');

    const gz = await rawGet(port, '/created', { 'Accept-Encoding': 'gzip' });
    assert.equal(gz.status, 201);
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.deepEqual(JSON.parse(zlib.gunzipSync(gz.body)), big);

    // ETag giữ nguyên giữa bản nén và bản gốc -> If-None-Match trả 304 không thân.
    const none = await rawGet(port, '/big');
    assert.equal(none.headers['content-encoding'], undefined, 'không gửi Accept-Encoding thì không nén');
    assert.deepEqual(JSON.parse(none.body), big);
    assert.equal(none.headers.etag, br.headers.etag);
    const cached = await rawGet(port, '/big', { 'Accept-Encoding': 'br', 'If-None-Match': br.headers.etag });
    assert.equal(cached.status, 304);
    assert.equal(cached.body.length, 0);
  } finally { server.close(); }
});

test('compressJson: không nén thân nhỏ, HEAD, no-transform, không phải JSON', async () => {
  const { server, port } = await start();
  try {
    const small = await rawGet(port, '/small', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(small.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(small.body), { ok: true });
    assert.match(small.headers.vary, /Accept-Encoding/);

    const head = await rawGet(port, '/big', { 'Accept-Encoding': 'br' }, 'HEAD');
    assert.equal(head.headers['content-encoding'], undefined);
    assert.equal(head.body.length, 0);

    const keep = await rawGet(port, '/no-transform', { 'Accept-Encoding': 'br' });
    assert.equal(keep.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(keep.body), big);

    const text = await rawGet(port, '/text', { 'Accept-Encoding': 'br' });
    assert.equal(text.headers['content-encoding'], undefined);
    assert.equal(text.body.toString(), 'x'.repeat(5000));
  } finally { server.close(); }
});

test('createApp có nén: phản hồi lỗi JSON vẫn đúng hợp đồng chung; fetch tự giải nén', async () => {
  const server = createApp({}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address();
    const res = await rawGet(port, '/api/v1/khong-ton-tai', { 'Accept-Encoding': 'gzip, br' });
    assert.equal(res.status, 404);
    const body = res.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(res.body)
      : res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(res.body) : res.body;
    assert.equal(JSON.parse(body).success, false);
    const viaFetch = await fetch(`http://127.0.0.1:${port}/`);
    assert.deepEqual(await viaFetch.json(), { message: 'Connected to the server.' });
  } finally { server.close(); }
});
