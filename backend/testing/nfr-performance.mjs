import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Agent, request as sendHttp } from 'node:http';
import { performance } from 'node:perf_hooks';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import { pool } from '../src/config/connections.js';
import { env } from '../src/config/env.js';
import { connectRedis, redis } from '../src/config/redis.js';
import { sequelize } from '../src/config/sequelize.js';
import { createSessionRepository } from '../src/modules/auth/session.repository.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createAccessControl } from '../src/modules/roles/access-control.js';
import { hashPassword } from '../src/shared/utils/password.js';

assert.match(env.DB_NAME, /^hrmss_test_[a-f0-9]{16}$/);
assert.equal(env.DB_HOST, '127.0.0.1');
assert.equal(new URL(env.REDIS_URL).hostname, '127.0.0.1');
assert.equal(new URL(process.env.PG_TEST_DATABASE_URL).pathname, '/' + env.DB_NAME);

const namespace = `nfr:${randomBytes(8).toString('hex')}:`;
const password = randomBytes(24).toString('hex');
const agent = new Agent({ keepAlive: true, maxSockets: 100, maxFreeSockets: 100 });
let server;
let baseUrl;
let names;
let listToken;
let sqlQueries = 0;
const serverTimes = [];

before(async () => {
  await connectRedis();
  const passwordHash = await hashPassword(password);
  names = Array.from({ length: 21 }, (_, i) => `nfr_customer_${i}`);
  const { rows: accounts } = await pool.query(
    `INSERT INTO hrmss.user_account (role_id, username, email, password_hash)
     SELECT roles.role_id, fixture.username, fixture.username || '@example.test', $2
     FROM hrmss.role roles CROSS JOIN unnest($1::text[]) AS fixture(username)
     WHERE roles.role_code = 'CUSTOMER' RETURNING user_id, username`, [names, passwordHash]
  );
  assert.equal(accounts.length, names.length);
  const owner = accounts.find(account => account.username === names[0]);
  const { rows: [customer] } = await pool.query(
    `INSERT INTO hrmss.customer (user_id, customer_name, phone)
     VALUES ($1, 'Synthetic customer', '0900000001') RETURNING customer_id`, [owner.user_id]
  );
  await pool.query(
    `INSERT INTO hrmss.service_request
       (request_code, customer_id, created_by, service_address_snapshot, contact_name_snapshot, contact_phone_snapshot, request_status)
     SELECT 'NFR-' || n, $1, $2, 'Synthetic address', 'Synthetic customer', '0900000001', 'RECEIVED'
     FROM generate_series(1, 50) AS n`, [customer.customer_id, owner.user_id]
  );
  const { rows: [newest] } = await pool.query(
    "UPDATE hrmss.service_request SET created_at = '2026-11-30 17:00:00' WHERE request_code = 'NFR-50' RETURNING request_id"
  );
  await pool.query(
    `INSERT INTO hrmss.repair_visit (request_id, visit_number, scheduled_start, scheduled_end)
     VALUES ($1, 1, '2026-12-02 01:00:00', '2026-12-02 03:00:00')`, [newest.request_id]
  );
  const { rows: [quotation] } = await pool.query(
    `INSERT INTO hrmss.quotation (quotation_code, request_id, created_by)
     VALUES ('NFR-QUOTE', $1, $2) RETURNING quotation_id`, [newest.request_id, owner.user_id]
  );
  await pool.query(
    `INSERT INTO hrmss.quotation_item (quotation_item_id, quotation_id, item_type, description_snapshot, quantity, unit_price)
     VALUES (9007199254740993, $1, 'OTHER', 'Synthetic quote item', 1, 50000)`, [quotation.quotation_id]
  );
  const sessions = createSessionRepository({ namespace });
  const accessControl = createAccessControl({ namespace });
  server = createApp({ sessionService: createSessionService({ sessions, accessControl }) }).listen(0, '127.0.0.1');
  server.prependListener('request', (_req, res) => {
    const started = performance.now();
    res.once('finish', () => serverTimes.push(performance.now() - started));
  });
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  listToken = (await login(names[0])).body.data.access_token;
  sequelize.addHook('afterQuery', () => { sqlQueries += 1; });
});

after(async () => {
  agent.destroy();
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  try {
    if (redis.isOpen) {
      for await (const key of redis.scanIterator({ MATCH: namespace + '*', COUNT: 100 })) await redis.del(key);
    }
  } finally {
    await Promise.all([pool.end(), sequelize.close(), redis.isOpen ? redis.quit() : undefined]);
  }
});

function request(path, { body, ...options }) {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const req = sendHttp(baseUrl + path, { agent, ...options }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        try {
          const responseBody = JSON.parse(Buffer.concat(chunks).toString());
          assert.equal(res.statusCode, 200, responseBody.code);
          resolve({ body: responseBody, elapsed: performance.now() - start });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('Benchmark HTTP request timed out')));
    req.end(body);
  });
}

function login(identifier) {
  return request('/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password }),
  });
}

function list(query = '', token = listToken) {
  return request('/customer/requests' + query, { headers: { Authorization: 'Bearer ' + token } });
}

function measure(results, queries, serverStarted) {
  const times = results.map(result => result.elapsed).sort((a, b) => a - b);
  const api = serverTimes.slice(serverStarted).sort((a, b) => a - b);
  assert.equal(api.length, times.length);
  const percentile = Math.ceil(0.95 * times.length) - 1;
  return {
    count: times.length,
    p95Ms: Number(times[percentile].toFixed(1)),
    serverP95Ms: Number(api[percentile].toFixed(1)),
    maxMs: Number(times.at(-1).toFixed(1)),
    sqlQueries: queries,
  };
}

test('TC-PERF-028: 100 concurrent customer request lists', async t => {
  const warmup = await list();
  assert.equal(warmup.body.data.pagination.total, 50);
  async function burst() {
    const before = sqlQueries;
    const firstTiming = serverTimes.length;
    const results = await Promise.all(Array.from({ length: 100 }, () => list()));
    assert.ok(results.every(result => result.body.data.pagination.total === 50));
    return measure(results, sqlQueries - before, firstTiming);
  }
  const firstBurst = await burst();
  await new Promise(setImmediate);
  const keepAlive = await burst();
  t.diagnostic(JSON.stringify({ firstBurst, keepAlive }));
  for (const metrics of [firstBurst, keepAlive]) {
    assert.ok(metrics.sqlQueries <= 2 * metrics.count, 'customer list exceeded two SQL queries per request');
    assert.ok(metrics.maxMs < 5000, 'customer list exceeded the maximum duration');
  }
  assert.ok(keepAlive.p95Ms < 1000, 'customer list missed the keep-alive latency target');
});

test('customer list keeps UTC times, large IDs and totals on empty pages', async () => {
  const search = '?search=NFR-50&from=2026-12-01&to=2026-12-01';
  const { body } = await list(search);
  assert.equal(body.data.pagination.total, 1);
  const [item] = body.data.items;
  assert.equal(item.request_code, 'NFR-50');
  assert.equal(item.created_at, '2026-11-30T17:00:00.000Z');
  assert.equal(item.visits[0].scheduled_start, '2026-12-02T01:00:00.000Z');
  assert.equal(item.quotations[0].items[0].quotation_item_id, '9007199254740993');
  assert.equal(item.quotations[0].items[0].warranty_entry_required, null);
  const beyondLastPage = (await list(search + '&page=2')).body.data;
  assert.deepEqual(beyondLastPage.items, []);
  assert.equal(beyondLastPage.pagination.total, 1);
  const otherToken = (await login(names[1])).body.data.access_token;
  const otherList = (await list(search, otherToken)).body.data;
  assert.deepEqual(otherList.items, []);
  assert.equal(otherList.pagination.total, 0);
});

test('TC-PERF-013: 20 concurrent logins with Argon2id accounts', async t => {
  const before = sqlQueries;
  const firstTiming = serverTimes.length;
  const results = await Promise.all(names.slice(1).map(login));
  assert.equal(new Set(results.map(result => result.body.data.account.user_id)).size, 20);
  const metrics = measure(results, sqlQueries - before, firstTiming);
  t.diagnostic(JSON.stringify(metrics));
  assert.ok(metrics.serverP95Ms < 500, 'login missed the latency target');
});
