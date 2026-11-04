import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { vietnamTime, createLogger, loggedService, logContext, errorFields } from '../src/shared/utils/logger.js';
import { createApp } from '../src/app.js';

test('logger excludes credentials, request payloads and raw error details', () => {
  const lines = [];
  const log = createLogger({ level: 'debug', write: line => lines.push(line) });
  logContext.run({ userId: '12', requestId: 'DROP_THIS_ID' }, () => {
    log.info('session.created', { password: 'SECRET', token: 'SECRET', cookie: 'SECRET',
      body: { password: 'SECRET' }, headers: { authorization: 'SECRET' },
      url: 'redis://user:SECRET@localhost', error: new Error('SECRET'), sessionRef: 'safe-reference', requestId: 'DROP_THIS_ID' });
  });
  assert.ok(!lines[0].includes('SECRET'));
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.userId, '12');
  assert.equal(Object.hasOwn(entry, 'requestId'), false);
  assert.ok(!lines[0].includes('DROP_THIS_ID'));
  assert.equal(entry.sessionRef, 'safe-reference'); assert.ok(entry.time);
  assert.deepEqual(errorFields({ name: 'Error', code: 'bad secret/url', message: 'SECRET' }),
    { errorType: 'Error', errorCode: undefined });
});

test('concurrent request contexts stay separate and logging does not change service results/errors', async () => {
  const lines = [];
  const log = createLogger({ level: 'debug', write: line => lines.push(JSON.parse(line)) });
  const failure = Object.assign(new Error('SECRET'), { status: 401, code: 'UNAUTHENTICATED' });
  const service = loggedService({
    async login(userId) { await Promise.resolve(); return { account: { user_id: userId } }; },
    async refresh() { throw failure; },
  }, 'session', { log });
  await Promise.all(['A', 'B'].map(userId => logContext.run({ userId }, async () => {
    assert.ok((await service.login(userId)).account);
    await assert.rejects(service.refresh('SECRET'), error => error === failure);
  })));
  assert.ok(!JSON.stringify(lines).includes('SECRET'));
  for (const userId of ['A', 'B']) {
    assert.equal(lines.filter(line => line.userId === userId).length, 4);
  }
  assert.doesNotThrow(() => createLogger({ write() { throw Error('disk full'); } }).info('test'));
});

test('HTTP logs omit query/header/body secrets without request IDs', async () => {
  const lines = [];
  const original = process.stdout.write;
  const server = createApp({ sessionService: { login: async () => ({ access_token: 'SECRET', expires_in: 900 }) } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  // Thu log ngắn hạn để kiểm tra response thực tế; khôi phục stdout trong finally.
  process.stdout.write = function (chunk, ...args) {
    const text = String(chunk);
    if (text.startsWith('{"time":')) { lines.push(text); return true; }
    return original.call(this, chunk, ...args);
  };
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/unknown?token=SECRET`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'SECRET', Authorization: 'Bearer SECRET' },
        body: JSON.stringify({ password: 'SECRET' }) });
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(Object.hasOwn(body, 'meta'), false);
    assert.equal(response.headers.get('x-request-id'), null);
    const entries = lines.map(line => JSON.parse(line));
    const entry = entries.find(line => line.event === 'http.completed');
    assert.equal(Object.hasOwn(entry, 'requestId'), false);
    assert.equal(entry.status, 404); assert.ok(!lines.join('').includes('SECRET'));
  } finally {
    process.stdout.write = original;
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
});

test('logger dùng giờ Việt Nam với offset +07:00', () => {
  assert.equal(vietnamTime(new Date('2026-10-28T18:30:00.123Z')), '2026-10-29T01:30:00.123+07:00');
});
