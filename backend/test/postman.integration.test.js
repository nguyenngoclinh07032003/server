import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createClient } from 'redis';
import { Op } from 'sequelize';
import { TestDatabase } from '../testing/database.js';
import { env } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createUserRepository } from '../src/modules/users/user.repository.js';
import { createSessionRepository } from '../src/modules/auth/session.repository.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createPermissionRepository } from '../src/modules/roles/permission.repository.js';
import { hashPassword } from '../src/shared/utils/password.js';
import { getModels } from '../src/db/sequelize.models.js';

// Chạy request và script collection qua HTTP thật; chỉ hỗ trợ các API pm đang dùng trong file.
test('Postman cốt lõi chạy đúng thứ tự với PostgreSQL/Redis thật',
  { skip: !process.env.PG_TEST_DATABASE_URL || process.env.REDIS_SESSION_TEST !== '1' }, async () => {
    const collection = JSON.parse(await fs.readFile(new URL('../docs/HRMSS-Auth.postman_collection.json', import.meta.url)));
    const db = new TestDatabase({ connectionString: process.env.PG_TEST_DATABASE_URL });
    const client = createClient({ url: env.REDIS_URL, socket: { reconnectStrategy: false } });
    client.on('error', () => {});
    const prefix = 'postman_' + randomBytes(6).toString('hex');
    const namespace = prefix + ':';
    const password = 'Fixture-' + randomBytes(12).toString('hex');
    const variables = new Map([['origin', env.CORS_ORIGIN[0]], ['demo_password', password],
      ['admin_identifier', prefix + '_admin'], ['admin_password', password],
      ['customer_identifier', prefix + '_customer'], ['customer_password', password],
      ['signup_username', prefix + '_signup'], ['signup_email', prefix + '_signup@example.test'],
      ['signup_full_name', 'Khách hàng fixture'], ['signup_phone', '0900000003'], ['signup_address', 'Địa chỉ fixture Postman, Hà Nội']]);
    const users = createUserRepository(db);
    let server;
    let assertions = 0;
    await db.connect();
    try {
      await client.connect();
      for (const role of ['ADMIN', 'CUSTOMER']) {
        const id = await users.insertAccount({ username: prefix + '_' + role.toLowerCase(), email: null,
          passwordHash: await hashPassword(password), roleCode: role });
        await users.insertProfile({ userId: id, full_name: 'Postman fixture', phone: '0900000004' });
      }
      const sessions = createSessionRepository({ client, connect: async () => {}, namespace });
      // Collection gửi lại refresh cũ ngay (bước 05 nhận 200 trong ân hạn hoặc 401): tắt ân hạn để luôn kiểm tra nhánh
      // phát hiện replay (401 + thu hồi nhóm, bước 06 cũng 401).
      server = createApp({ sessionService: createSessionService({ sessions, users, refreshReuseGraceSeconds: 0,
        permissions: createPermissionRepository(db) }) }).listen(0, '127.0.0.1');
      await once(server, 'listening');
      variables.set('base_url', `http://127.0.0.1:${server.address().port}/api/v1`);
      const replace = value => value.replace(/{{([^}]+)}}/g, (_, key) => {
        assert.ok(variables.has(key), 'Thiếu biến ' + key); return variables.get(key);
      });
      for (const folder of collection.item) for (const item of folder.item) {
        const pm = {
          collectionVariables: { get: key => variables.get(key), set: (key, value) => variables.set(key, value) },
          test(name, run) { try { run(); assertions++; } catch (error) { throw new Error(item.name + ': ' + name, { cause: error }); } },
          expect: actual => ({ to: { eql: expected => assert.deepEqual(actual, expected) } }),
        };
        // Postman có sẵn atob/btoa trong sandbox (collection dùng để đọc payload JWT).
        const sandbox = vm.createContext({ pm, atob, btoa });
        const execute = (events, phase) => {
          for (const event of events ?? []) if (event.listen === phase) {
            new vm.Script(event.script.exec.join('\n')).runInContext(sandbox, { timeout: 1000 });
          }
        };
        execute(collection.event, 'prerequest'); execute(folder.event, 'prerequest'); execute(item.event, 'prerequest');
        const request = item.request;
        const response = await fetch(replace(request.url), { method: request.method,
          headers: Object.fromEntries(request.header.filter(header => !header.disabled).map(header => [header.key, replace(header.value)])),
          ...(request.body ? { body: replace(request.body.raw) } : {}) });
        const body = await response.json();
        pm.response = { code: response.status, json: () => body, headers: { get: key => response.headers.get(key) } };
        execute(item.event, 'test'); execute(folder.event, 'test'); execute(collection.event, 'test');
      }
      assert.ok(assertions >= 70);
    } finally {
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      const { user_account: Account } = getModels(db.sequelize);
      const demoPrefix = variables.get('run_id');
      await Account.destroy({ where: { [Op.or]: [{ username: { [Op.startsWith]: prefix } },
        ...(demoPrefix ? [{ username: { [Op.startsWith]: 'demo_' + demoPrefix + '_' } }] : [])] } });
      if (client.isOpen) {
        for await (const key of client.scanIterator({ MATCH: namespace + '*', COUNT: 100 })) await client.del(key);
        await client.quit();
      }
      await db.end();
    }
  });
