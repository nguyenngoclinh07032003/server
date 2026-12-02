import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { createClient } from 'redis';
import { env } from '../src/config/env.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createSessionRepository } from '../src/modules/auth/session.repository.js';
import { hashPassword } from '../src/shared/utils/password.js';
const digest = token => createHash('sha256').update(token).digest('hex');
const unauthorized = promise => assert.rejects(promise, { status: 401 });

test('real Redis session lifecycle (isolated namespace, simulated users)', { skip: process.env.REDIS_SESSION_TEST !== '1' }, async t => {
  const client = createClient({ url: env.REDIS_URL, socket: { reconnectStrategy: false, connectTimeout: 3000 } });
  client.on('error', () => {});
  await client.connect();
  const namespace = `hrmss-test:${randomBytes(12).toString('hex')}:`;
  const repository = createSessionRepository({ client, connect: async () => {}, namespace });
  const user = { user_id: '123', username: 'session_test', role_code: 'CUSTOMER', account_status: 'ACTIVE',
    password_hash: await hashPassword('Example123!') };
  const fakeUsers = {
    findCredentialsByIdentifier: async () => user,
    findAccountById: async () => ({ ...user }),
    updateLastLogin: async () => {},
  };
  const permissions = { findPermissionsByUserId: async () => ['repair.read'] };
  // Mặc định tắt ân hạn để kiểm tra phát hiện replay ngay; graceService bật ân hạn 30 giây.
  const service = createSessionService({ sessions: repository, permissions, users: fakeUsers, refreshReuseGraceSeconds: 0 });
  const graceService = createSessionService({ sessions: repository, permissions, users: fakeUsers, refreshReuseGraceSeconds: 30 });
  const login = () => service.login({ identifier: user.username, password: 'Example123!' });
  const blocked = (type, value) => namespace + 'hrmss:auth:blacklist:' + type + ':' + value;
  try {
    await t.test('concurrent refresh allows one rotation and replay revokes its result', async () => {
      const first = await login();
      const outcomes = await Promise.allSettled([service.refresh(first.refreshToken), service.refresh(first.refreshToken)]);
      assert.equal(outcomes.filter(value => value.status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter(value => value.status === 'rejected').length, 1);
      const winner = outcomes.find(value => value.status === 'fulfilled').value;
      await unauthorized(service.authenticate(winner.access_token));
    });
    await t.test('grace window: concurrent refresh keeps the family and both new tokens stay usable', async () => {
      const first = await login();
      const outcomes = await Promise.all([graceService.refresh(first.refreshToken), graceService.refresh(first.refreshToken)]);
      for (const pair of outcomes) {
        await graceService.authenticate(pair.access_token);
        // Tab nào giữ cookie cuối cùng cũng refresh tiếp được.
        const next = await graceService.refresh(pair.refreshToken);
        await graceService.authenticate(next.access_token);
      }
      await graceService.authenticate(first.access_token);
    });
    await t.test('grace window expired: reuse revokes the family', async () => {
      const first = await login();
      const second = await graceService.refresh(first.refreshToken);
      // Giả lập đã quá ân hạn: xóa khóa refresh-grace của token cũ.
      assert.equal(await client.del(namespace + 'hrmss:auth:refresh-grace:' + digest(first.refreshToken)), 1);
      await unauthorized(graceService.refresh(first.refreshToken));
      await unauthorized(graceService.authenticate(second.access_token));
      await unauthorized(graceService.refresh(second.refreshToken));
    });
    await t.test('missing generation fails closed and cannot resurrect an old family', async () => {
      const first = await login();
      await client.del(namespace + 'hrmss:auth:generation:' + user.user_id);
      await unauthorized(service.authenticate(first.access_token));
      await unauthorized(service.refresh(first.refreshToken));
      const second = await login();
      await service.authenticate(second.access_token);
      await unauthorized(service.authenticate(first.access_token));
      await unauthorized(service.refresh(first.refreshToken));
    });
    await t.test('blacklist rejects even an otherwise live access token', async () => {
      const first = await login();
      await client.set(blocked('access', digest(first.access_token)), 'revoked', { EX: 900 });
      await unauthorized(service.authenticate(first.access_token));
      const second = await service.refresh(first.refreshToken);
      const state = await repository.findRefresh(digest(second.refreshToken));
      await client.set(blocked('family', state.familyId), 'revoked', { EX: 900 });
      await unauthorized(service.authenticate(second.access_token));
      await unauthorized(service.refresh(second.refreshToken));
    });
    await t.test('logout-all scan preserves logins issued after generation changes and other users', async () => {
      const first = await login();
      const other = { accessHash: randomBytes(32).toString('hex'), refreshHash: randomBytes(32).toString('hex'),
        familyId: randomBytes(32).toString('hex'), userId: '456', accessSeconds: 900, refreshSeconds: 604800 };
      await repository.create(other);
      const later = { ...other, userId: user.user_id, accessHash: randomBytes(32).toString('hex'),
        refreshHash: randomBytes(32).toString('hex'), familyId: randomBytes(32).toString('hex') };
      const concurrent = createSessionRepository({ namespace, connect: async () => {}, client: {
        eval: client.eval.bind(client),
        async *scanIterator(options) {
          await repository.create(later);
          yield* client.scanIterator(options);
        },
      } });
      await concurrent.revokeAll(user.user_id);
      await unauthorized(service.authenticate(first.access_token));
      assert.equal(await repository.find(later.accessHash), user.user_id);
      assert.equal(await repository.find(other.accessHash), '456');
      assert.equal(await client.exists(blocked('access', later.accessHash)), 0);
      assert.equal(await client.exists(blocked('refresh', later.refreshHash)), 0);
      assert.equal(await client.exists(blocked('access', other.accessHash)), 0);
    });
  } finally {
    for await (const key of client.scanIterator({ MATCH: namespace + '*', COUNT: 100 })) await client.del(key);
    await client.quit();
  }
});
