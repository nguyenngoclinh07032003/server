import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

// Test chạy ở chế độ JSON để parse được từng dòng; phải đặt TRƯỚC khi import logger,
// vì logger gốc đọc LOG_PRETTY từ env.js lúc import. dotenv không ghi đè biến đã có.
process.env.LOG_PRETTY = 'false';
process.env.LOG_LEVEL = 'trace';
const { AppLogger, RequestContextStore, vietnamTime, redact, redactText } = await import('../src/shared/utils/logger.js');
const { createApp } = await import('../src/app.js');

/** Logger ghi vào mảng thay vì stdout; trả về các dòng JSON đã parse. */
function memoryLogger(level = 'trace') {
  const raw = [];
  const root = AppLogger.create({ level, pretty: false, destination: { write: (line) => raw.push(line) } });
  return { root, raw, entries: () => raw.map((line) => JSON.parse(line)) };
}

test('redact che key nhạy cảm ở mọi độ sâu, mọi kiểu đặt tên', () => {
  const out = redact({
    password: 'SECRET', password_hash: 'SECRET', passwordHash: 'SECRET', 'refresh-token': 'SECRET',
    nested: { deeper: { authorization: 'SECRET', email: 'SECRET', ok: 1 } },
    list: [{ otp: 'SECRET' }],
  });
  assert.ok(!JSON.stringify(out).includes('SECRET'));
  assert.equal(out.nested.deeper.ok, 1);
});

test('redactText che JWT, refresh token, credentials trong URL, email và khử CRLF/ANSI', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMiJ9.c2lnbmF0dXJlLXZhbHVl';
  const refresh = 'a'.repeat(64);
  const text = redactText(`Bearer ${jwt} ${refresh} redis://user:SECRET@host:6379 hieubt@gmail.com\r\n{"forged":1}\x1b[31m`);
  for (const leaked of [jwt, refresh, 'SECRET', 'hieubt@gmail.com', '\r', '\n', '\x1b']) {
    assert.ok(!text.includes(leaked), `còn lộ ${JSON.stringify(leaked)}`);
  }
  assert.ok(text.includes('//***:***@host'));
});

test('lỗi chỉ giữ name/message/code/stack, không đi vào sql/parameters/parent của Sequelize', () => {
  const error = Object.assign(new Error('connect postgres://u:SECRET@h/db'), {
    name: 'SequelizeConnectionError',
    sql: 'SELECT SECRET',
    parameters: ['SECRET'],
    parent: { code: '28P01', message: 'SECRET', password: 'SECRET' },
  });
  const out = redact(error);
  assert.equal(out.name, 'SequelizeConnectionError');
  assert.equal(out.code, '28P01');
  assert.ok(out.stack.includes('\n'), 'stack giữ xuống dòng để đọc được');
  assert.ok(!JSON.stringify(out).includes('SECRET'));
});

test('dòng log JSON: level dạng chữ, giờ +07:00, message và meta đã được che', () => {
  const { root, raw, entries } = memoryLogger();
  const log = root.child('SessionService');
  log.info('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMiJ9.c2lnbmF0dXJlLXZhbHVl\r\n{"level":"info"}', {
    body: { password: 'SECRET' }, headers: { cookie: 'SECRET' }, safe: 'ok',
  });
  log.error('Kết nối thất bại', new Error('redis://u:SECRET@h'));
  assert.ok(!raw.join('').includes('SECRET'));
  assert.equal(raw[0].split('\n').filter(Boolean).length, 1, 'CRLF không tạo dòng log giả');
  const [info, error] = entries();
  assert.equal(info.level, 'info');
  assert.equal(info.context, 'SessionService');
  assert.match(info.time, /\+07:00$/);
  assert.equal(info.meta.safe, 'ok');
  assert.equal(error.level, 'error');
  assert.equal(error.err.name, 'Error');
  assert.ok(error.err.stack);
});

test('[TAG] helpers ghi tag, meta và message đúng định dạng', () => {
  const { root, entries } = memoryLogger();
  const log = root.child('Svc');
  log.step('verify-password');
  log.operation('UPDATE', 'service_request', { action: 'cancel', serviceRequestId: 15 }, 12.34);
  log.auth('LOGIN_FAILED', '-', 'unknown_user', { level: 'warn' });
  log.auth('NOT_A_REAL_ACTION', 1);
  log.performance('slow-op', 1500);
  log.performance('fast-op', 3);
  const [step, op, auth, unknown, slow, fast] = entries();
  assert.deepEqual([step.level, step.tag, step.msg], ['debug', 'STEP', '[STEP] verify-password']);
  assert.equal(op.msg, '[UPDATE] service_request | cancel | 12.3ms');
  assert.equal(op.meta.serviceRequestId, 15);
  assert.deepEqual([auth.level, auth.tag, auth.msg], ['warn', 'AUTH', '[AUTH] LOGIN_FAILED | User: - | unknown_user']);
  assert.equal(unknown.meta.unknownAction, true, 'action ngoài AUTH_ACTIONS bị gắn cờ');
  assert.equal(slow.level, 'warn');
  assert.equal(fast.level, 'debug');
});

test('requestId/userId lấy theo từng request, không lẫn giữa các request đồng thời', async () => {
  const { root, entries } = memoryLogger();
  const log = root.child('Svc'); // tạo MỘT lần, phục vụ mọi request
  await Promise.all(['A', 'B'].map((id) => RequestContextStore.run({ requestId: `req-${id}-0000` }, async () => {
    RequestContextStore.setUser(id);
    await Promise.resolve();
    log.info('một');
    await new Promise((resolve) => setImmediate(resolve));
    log.info('hai');
  })));
  for (const id of ['A', 'B']) {
    const mine = entries().filter((e) => e.requestId === `req-${id}-0000`);
    assert.equal(mine.length, 2);
    assert.ok(mine.every((e) => e.userId === id));
  }
});

test('lỗi ghi log không làm hỏng nghiệp vụ', () => {
  const broken = AppLogger.create({ destination: { write() { throw new Error('disk full'); } } });
  assert.doesNotThrow(() => broken.info('test'));
  assert.doesNotThrow(() => broken.auth('LOGIN_SUCCESS', 1));
  assert.doesNotThrow(() => broken.http('GET', '/', 200, 1));
});

test('dòng truy cập HTTP: có X-Request-Id, không log query/header/body', async () => {
  const lines = [];
  const original = process.stdout.write;
  const server = createApp({ sessionService: { login: async () => ({ access_token: 'SECRET', expires_in: 900 }) } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  // Thu log ngắn hạn để kiểm tra response thực tế; khôi phục stdout trong finally.
  process.stdout.write = function (chunk, ...args) {
    const text = String(chunk);
    if (text.startsWith('{"level":')) { lines.push(text); return true; }
    return original.call(this, chunk, ...args);
  };
  try {
    const response = await fetch(`${base}/api/v1/unknown?token=SECRET`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'SECRET', Authorization: 'Bearer SECRET', 'X-Request-Id': 'bad id {"forged":1}' },
      body: JSON.stringify({ password: 'SECRET' }),
    });
    assert.equal(response.status, 404);
    await response.json();
    const generated = response.headers.get('x-request-id');
    assert.match(generated, /^[0-9a-f-]{36}$/, 'request id bẩn từ client bị thay bằng UUID');

    const echoed = await fetch(`${base}/api/v1/unknown`, { headers: { 'X-Request-Id': 'client-trace-12345' } });
    await echoed.json();
    assert.equal(echoed.headers.get('x-request-id'), 'client-trace-12345');

    const entries = lines.map((line) => JSON.parse(line));
    const access = entries.find((e) => e.requestId === generated && e.method === 'POST');
    assert.equal(access.url, '/api/v1/unknown');
    assert.equal(access.statusCode, 404);
    assert.equal(access.level, 'warn');
    assert.ok(entries.some((e) => e.requestId === generated && e.tag === 'HTTP' && e.meta.code === 'NOT_FOUND'),
      'error-handler ghi mã lỗi cùng requestId');
    assert.ok(!lines.join('').includes('SECRET'));
    assert.ok(!lines.join('').includes('forged'));
  } finally {
    process.stdout.write = original;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('logger dùng giờ Việt Nam với offset +07:00', () => {
  assert.equal(vietnamTime(new Date('2026-10-28T18:30:00.123Z')), '2026-10-29T01:30:00.123+07:00');
});
