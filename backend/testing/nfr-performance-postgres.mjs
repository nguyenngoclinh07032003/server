// Real PostgreSQL 16 + Redis 7 Performance NFR Benchmarks:
// TC-PERF-004, TC-PERF-008, TC-PERF-011, TC-PERF-016, TC-PERF-025, TC-PERF-026
// + (retest 10/12/2026) TC-PERF-003, TC-PERF-005, TC-PERF-015, TC-PERF-018, TC-PERF-021, TC-PERF-024
// Runs strictly against throwaway local Docker containers (127.0.0.1:15433 / 127.0.0.1:16380).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Agent, request as httpRequest } from 'node:http';
import { Worker } from 'node:worker_threads';
import pg from 'pg';

import { createApp } from '../src/app.js';
import { pool } from '../src/config/connections.js';
import { env } from '../src/config/env.js';
import { connectRedis, redis } from '../src/config/redis.js';
import { sequelize } from '../src/config/sequelize.js';
import { createSessionRepository } from '../src/modules/auth/session.repository.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createAccessControl } from '../src/modules/roles/access-control.js';
import { hashPassword } from '../src/shared/utils/password.js';
import { signJwt } from '../src/shared/utils/jwt.js';
import { addDaysYmd, vnYmd } from '../src/shared/utils/vn-date.js';
import { createDashboardService } from '../src/modules/dashboard/dashboard.service.js';
import { createReportsService } from '../src/modules/reports/reports.service.js';
import { signPayosData } from '../src/modules/billing/payos-client.js';

const execFileAsync = promisify(execFile);
// docker stats: chạy trong container runner (không có docker CLI) thì ghi 'unavailable' — số liệu lấy bằng sampler phía host.
async function dockerStats() {
  try {
    const { stdout } = await execFileAsync('docker', ['stats', '--no-stream', '--format', '{{.Name}}: CPU={{.CPUPerc}} MEM={{.MemUsage}}', 'hrmss-perf-pg', 'hrmss-perf-redis']);
    return stdout.trim().split(/\r?\n/);
  } catch {
    return ['unavailable in runner (see host docker stats sampler log)'];
  }
}

assert.equal(env.DB_HOST, '127.0.0.1', 'Must target local throwaway Postgres only');
assert.equal(env.DB_PORT, 15433, 'Must target throwaway port 15433 only');
assert.equal(new URL(env.REDIS_URL).hostname, '127.0.0.1', 'Must target local throwaway Redis only');

const namespace = `perfpg:${randomBytes(6).toString('hex')}:`;
const digest = (v) => createHash('sha256').update(v).digest('hex');

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}
function summarize(times) {
  return {
    count: times.length,
    p50: Number(percentile(times, 50).toFixed(1)),
    p95: Number(percentile(times, 95).toFixed(1)),
    max: Number(Math.max(...times).toFixed(1)),
  };
}

let server;
let baseUrl;
let adminToken;
let managerToken;
let officeToken;
let customerTokens = [];
let techTokens = [];
let sampleRequestId;
// Dùng cho các benchmark thêm ngày 10/12/2026.
let sessionsRef;
let sessionServiceRef;
let adminId;
let techIds = [];
let customerIds = [];
let serviceRow;
const keepAliveAgent = new Agent({ keepAlive: true, maxSockets: 120, maxFreeSockets: 120 });

function httpGetJson(url, headers) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: 'GET', headers, agent: keepAliveAgent }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, body });
      });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('HTTP timeout')));
    req.end();
  });
}

async function issueSession(sessions, userId, roleCode) {
  const accessToken = signJwt({ sub: String(userId), role: roleCode, jti: randomBytes(8).toString('hex'), exp: Math.floor(Date.now() / 1000) + 3600 }, env.JWT_SECRET);
  const refreshToken = randomBytes(32).toString('hex');
  await sessions.create({
    accessHash: digest(accessToken),
    refreshHash: digest(refreshToken),
    familyId: randomBytes(16).toString('hex'),
    userId: String(userId),
    accessSeconds: 3600,
    refreshSeconds: 86400,
  });
  return accessToken;
}

test.before(async () => {
  // 1. Initialize schema.sql & seed.sql on clean throwaway DB
  // Chặn an toàn: bước sau DROP SCHEMA, nên chỉ chạy trên DB dùng một lần (hrmss_perf / hrmss_test_<16 hex>).
  if (!/^(hrmss_perf|hrmss_test_[0-9a-f]{16})$/.test(env.DB_NAME)) {
    throw new Error(`Refusing to reset schema on non-throwaway database "${env.DB_NAME}"`);
  }
  const initClient = new pg.Client({
    host: env.DB_HOST, port: env.DB_PORT, user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
  });
  await initClient.connect();
  try {
    await initClient.query('DROP SCHEMA IF EXISTS hrmss CASCADE;');
    for (const file of ['schema.sql', 'seed.sql']) {
      const sql = await fs.readFile(new URL(`../../database/${file}`, import.meta.url), 'utf8');
      await initClient.query(sql);
    }
  } finally {
    await initClient.end();
  }

  await connectRedis();
  const pwHash = await hashPassword('PerfSeed#2026!');

  // 2. Seed ADMIN + OFFICE_STAFF + 120 TECHNICIANS + 80 CUSTOMERS (= 202 accounts for 200+ active sessions)
  const { rows: [adminRow] } = await pool.query(
    `INSERT INTO hrmss.user_account (role_id, username, email, password_hash, account_status, email_verified)
     SELECT role_id, 'perf_admin', 'perf_admin@example.test', $1, 'ACTIVE', true
     FROM hrmss.role WHERE role_code = 'ADMIN' RETURNING user_id`, [pwHash],
  );
  const { rows: [officeRow] } = await pool.query(
    `INSERT INTO hrmss.user_account (role_id, username, email, password_hash, account_status, email_verified)
     SELECT role_id, 'perf_office', 'perf_office@example.test', $1, 'ACTIVE', true
     FROM hrmss.role WHERE role_code = 'OFFICE_STAFF' RETURNING user_id`, [pwHash],
  );
  const { rows: [managerRow] } = await pool.query(
    `INSERT INTO hrmss.user_account (role_id, username, email, password_hash, account_status, email_verified)
     SELECT role_id, 'perf_manager', 'perf_manager@example.test', $1, 'ACTIVE', true
     FROM hrmss.role WHERE role_code = 'MANAGER' RETURNING user_id`, [pwHash],
  );
  await pool.query(
    `INSERT INTO hrmss.user_information (user_id, full_name, phone) VALUES ($1, 'Perf Admin', '0900000001'), ($2, 'Perf Office', '0900000002'), ($3, 'Perf Manager', '0900000003')`,
    [adminRow.user_id, officeRow.user_id, managerRow.user_id],
  );

  // 120 ACTIVE technicians with specialties, shifts, and GPS
  const { rows: techRows } = await pool.query(
    `INSERT INTO hrmss.user_account (role_id, username, email, password_hash, employee_code, account_status, email_verified)
     SELECT r.role_id, 'perf_tech_' || n, 'perf_tech_' || n || '@example.test', $1, 'THO-' || lpad(n::text, 3, '0'), 'ACTIVE', true
     FROM hrmss.role r CROSS JOIN generate_series(1, 120) AS n
     WHERE r.role_code = 'TECHNICIAN' RETURNING user_id`, [pwHash],
  );
  await pool.query(
    `INSERT INTO hrmss.user_information (user_id, full_name, phone, employment_status, is_accepting_jobs)
     SELECT u.user_id, 'Tech ' || u.username, '091' || lpad((row_number() OVER ())::text, 7, '0'), 'active', true
     FROM hrmss.user_account u WHERE u.username LIKE 'perf_tech_%'`,
  );

  const { rows: catRows } = await pool.query('SELECT category_id FROM hrmss.service_category ORDER BY category_id LIMIT 4');
  const { rows: svcRows } = await pool.query('SELECT service_id, category_id, service_name, base_price FROM hrmss.service WHERE is_active = true ORDER BY service_id LIMIT 5');
  assert.ok(catRows.length >= 2 && svcRows.length >= 1, 'Seeded categories and services must exist');

  // Give all 120 technicians 2 specialties, an AVAILABLE shift covering tomorrow 00:00..23:59 UTC, and GPS around Hanoi
  await pool.query(
    `INSERT INTO hrmss.technician_specialty (technician_id, category_id, maintained_by)
     SELECT u.user_id, c.category_id, $1
     FROM hrmss.user_account u
     CROSS JOIN (SELECT category_id FROM hrmss.service_category ORDER BY category_id LIMIT 2) c
     WHERE u.username LIKE 'perf_tech_%' ON CONFLICT DO NOTHING`, [adminRow.user_id],
  );
  await pool.query(
    `INSERT INTO hrmss.technician_shift (technician_id, starts_at, ends_at, shift_status)
     SELECT u.user_id, (now() AT TIME ZONE 'UTC') - interval '2 hours', (now() AT TIME ZONE 'UTC') + interval '48 hours', 'AVAILABLE'
     FROM hrmss.user_account u WHERE u.username LIKE 'perf_tech_%'`,
  );
  await pool.query(
    `INSERT INTO hrmss.user_location_state (user_id, location_sharing_enabled, latitude, longitude, location_accuracy, location_recorded_at, location_received_at, location_session_expires_at)
     SELECT u.user_id, true, 21.0200 + ((row_number() OVER ()) % 20) * 0.002, 105.8000 + ((row_number() OVER ()) / 20) * 0.003,
            10, (now() AT TIME ZONE 'UTC') - interval '2 minutes', (now() AT TIME ZONE 'UTC') - interval '1 minute', (now() AT TIME ZONE 'UTC') + interval '4 hours'
     FROM hrmss.user_account u WHERE u.username LIKE 'perf_tech_%'`,
  );

  // 80 customers
  const { rows: custAcctRows } = await pool.query(
    `INSERT INTO hrmss.user_account (role_id, username, email, password_hash, account_status, email_verified)
     SELECT r.role_id, 'perf_cust_' || n, 'perf_cust_' || n || '@example.test', $1, 'ACTIVE', true
     FROM hrmss.role r CROSS JOIN generate_series(1, 80) AS n
     WHERE r.role_code = 'CUSTOMER' RETURNING user_id`, [pwHash],
  );
  const { rows: custRows } = await pool.query(
    `INSERT INTO hrmss.customer (user_id, customer_name, phone, email)
     SELECT u.user_id, 'Customer ' || u.username, '098' || lpad((row_number() OVER ())::text, 7, '0'), u.email
     FROM hrmss.user_account u WHERE u.username LIKE 'perf_cust_%' RETURNING customer_id, user_id`,
  );

  // 3. Seed 600 service_requests across 180 days (6 months) + visits + assignments + payments + reviews
  const { rows: reqRows } = await pool.query(
    `WITH custs AS (
       SELECT customer_id, user_id, row_number() OVER (ORDER BY customer_id) AS rn, count(*) OVER () AS cnt
       FROM hrmss.customer WHERE customer_name LIKE 'Customer perf_cust_%'
     ),
     gen AS (
       SELECT n,
              ((n - 1) % (SELECT cnt FROM custs LIMIT 1)) + 1 AS cust_rn,
              (now() AT TIME ZONE 'UTC') - ((n % 180) || ' days')::interval AS created_ts,
              CASE
                WHEN n % 10 IN (0,1,2,3,4,5) THEN 'COMPLETED'
                WHEN n % 10 IN (6,7) THEN 'IN_PROGRESS'
                WHEN n % 10 = 8 THEN 'PENDING_PAYMENT'
                ELSE 'RECEIVED'
              END AS st
       FROM generate_series(1, 600) AS n
     )
     INSERT INTO hrmss.service_request (
       request_code, customer_id, created_by, request_type, request_source, request_status,
       contact_name_snapshot, contact_phone_snapshot, service_address_snapshot,
       service_latitude, service_longitude, preferred_time, preferred_time_end,
       estimated_total, created_at, updated_at
     )
     SELECT 'PERF6M-' || lpad(g.n::text, 4, '0'), c.customer_id, c.user_id, 'STANDARD', 'APP', g.st,
            'Perf Customer', '0980000001', '100 Cau Giay, Ha Noi',
            21.0310, 105.8120,
            CASE WHEN g.st = 'RECEIVED' THEN (now() AT TIME ZONE 'UTC') + interval '4 hours' ELSE g.created_ts + interval '2 hours' END,
            CASE WHEN g.st = 'RECEIVED' THEN (now() AT TIME ZONE 'UTC') + interval '6 hours' ELSE g.created_ts + interval '4 hours' END,
            300000.00, g.created_ts, g.created_ts
     FROM gen g JOIN custs c ON c.rn = g.cust_rn
     RETURNING request_id, request_status, customer_id, created_at`,
  );

  // Attach services to all 600 requests
  const svc = svcRows[0];
  await pool.query(
    `INSERT INTO hrmss.service_request_service (request_id, service_id, service_name_snapshot, selected_price)
     SELECT r.request_id, $1, $2, $3 FROM hrmss.service_request r WHERE r.request_code LIKE 'PERF6M-%'`,
    [svc.service_id, svc.service_name, svc.base_price],
  );

  // Create repair_visits + technician_assignments for non-RECEIVED requests (540 visits)
  const { rows: visitRows } = await pool.query(
    `INSERT INTO hrmss.repair_visit (request_id, visit_number, visit_status, scheduled_start, scheduled_end, created_at)
     SELECT r.request_id, 1,
            CASE WHEN r.request_status = 'COMPLETED' THEN 'WORK_COMPLETED' ELSE 'IN_PROGRESS' END,
            r.preferred_time, r.preferred_time_end, r.created_at
     FROM hrmss.service_request r
     WHERE r.request_code LIKE 'PERF6M-%' AND r.request_status <> 'RECEIVED'
     RETURNING visit_id, request_id, visit_status, created_at`,
  );

  await pool.query(
    `WITH techs AS (
       SELECT user_id, row_number() OVER (ORDER BY user_id) AS rn, count(*) OVER () AS cnt
       FROM hrmss.user_account WHERE username LIKE 'perf_tech_%'
     ),
     vs AS (
       SELECT v.visit_id, v.visit_status, v.created_at,
              ((row_number() OVER (ORDER BY v.visit_id) - 1) % (SELECT cnt FROM techs LIMIT 1)) + 1 AS trn
       FROM hrmss.repair_visit v
       JOIN hrmss.service_request r ON r.request_id = v.request_id
       WHERE r.request_code LIKE 'PERF6M-%'
     )
     INSERT INTO hrmss.technician_assignment (visit_id, technician_id, assigned_by, assignment_status, assigned_at, created_at)
     SELECT vs.visit_id, t.user_id, $1,
            CASE WHEN vs.visit_status = 'WORK_COMPLETED' THEN 'ENDED' ELSE 'ACTIVE' END,
            vs.created_at, vs.created_at
     FROM vs JOIN techs t ON t.rn = vs.trn`, [adminRow.user_id],
  );

  // Payments for COMPLETED requests (360 rows)
  await pool.query(
    `INSERT INTO hrmss.payment (request_id, amount, payment_method, payment_channel, payment_status, recorded_by, created_at)
     SELECT r.request_id, 300000.00, 'BANK_TRANSFER', 'ONLINE', 'CONFIRMED', $1, r.created_at + interval '3 hours'
     FROM hrmss.service_request r WHERE r.request_code LIKE 'PERF6M-%' AND r.request_status = 'COMPLETED'`, [adminRow.user_id],
  );

  // Reviews for half of COMPLETED requests
  await pool.query(
    `INSERT INTO hrmss.customer_review (request_id, customer_id, technician_id, rating, review_text, created_at)
     SELECT r.request_id, r.customer_id, a.technician_id, 5, 'Tot', r.created_at + interval '4 hours'
     FROM hrmss.service_request r
     JOIN hrmss.repair_visit v ON v.request_id = r.request_id
     JOIN hrmss.technician_assignment a ON a.visit_id = v.visit_id
     WHERE r.request_code LIKE 'PERF6M-%' AND r.request_status = 'COMPLETED' AND (r.request_id % 2 = 0)
     ON CONFLICT (request_id) DO NOTHING`,
  );

  await pool.query('ANALYZE;');

  sampleRequestId = reqRows.find((r) => r.request_status === 'RECEIVED').request_id;

  // 4. Start real Express app backed by real Sequelize + real Redis 7
  const sessions = createSessionRepository({ namespace });
  const accessControl = createAccessControl({ namespace });
  const sessionService = createSessionService({ sessions, accessControl });
  sessionsRef = sessions;
  sessionServiceRef = sessionService;
  adminId = adminRow.user_id;
  techIds = techRows.slice(0, 117).map((u) => String(u.user_id));
  customerIds = custAcctRows.map((u) => String(u.user_id));
  serviceRow = svcRows[0];
  server = createApp({ sessionService }).listen({ port: 0, host: '127.0.0.1', backlog: 1024 });
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  // Issue 200+ real Redis sessions (admin + manager + office + 80 customers + 117 technicians = 200 active sessions)
  adminToken = await issueSession(sessions, adminRow.user_id, 'ADMIN');
  managerToken = await issueSession(sessions, managerRow.user_id, 'MANAGER');
  officeToken = await issueSession(sessions, officeRow.user_id, 'OFFICE_STAFF');
  customerTokens = await Promise.all(custAcctRows.map((u) => issueSession(sessions, u.user_id, 'CUSTOMER')));
  techTokens = await Promise.all(techRows.slice(0, 117).map((u) => issueSession(sessions, u.user_id, 'TECHNICIAN')));
});

test.after(async () => {
  keepAliveAgent.destroy();
  await loadWorker?.terminate();
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  await Promise.all([pool.end(), sequelize.close(), redis.isOpen ? redis.quit() : undefined]);
});

// ============================================================================
// TC-PERF-011: Database query time on key joins (EXPLAIN ANALYZE on real PG 16)
// ============================================================================
test('TC-PERF-011: EXPLAIN ANALYZE on key HRMSS join queries on PostgreSQL 16 (jit=off, < 500 ms)', async () => {
  const [[jitRow]] = await sequelize.query("SELECT current_setting('jit') AS jit;");
  assert.equal(jitRow.jit, 'off', 'Sequelize connection must run with jit=off');

  const queries = [
    {
      name: 'customer_requests_join',
      sql: `EXPLAIN (ANALYZE, FORMAT JSON)
            SELECT r.request_id, r.request_code, r.request_status, c.customer_name, count(rs.request_service_id) AS svc_cnt
            FROM hrmss.service_request r
            JOIN hrmss.customer c ON c.customer_id = r.customer_id
            LEFT JOIN hrmss.service_request_service rs ON rs.request_id = r.request_id
            GROUP BY r.request_id, c.customer_name
            ORDER BY r.created_at DESC LIMIT 20`,
    },
    {
      name: 'office_list_with_lead_tech',
      sql: `EXPLAIN (ANALYZE, FORMAT JSON)
            SELECT r.request_id, r.request_code, r.request_status, a.technician_id, u.employee_code
            FROM hrmss.service_request r
            LEFT JOIN hrmss.repair_visit v ON v.request_id = r.request_id
            LEFT JOIN hrmss.technician_assignment a ON a.visit_id = v.visit_id AND a.assignment_status <> 'CANCELLED'
            LEFT JOIN hrmss.user_account u ON u.user_id = a.technician_id
            ORDER BY r.created_at DESC LIMIT 20`,
    },
    {
      name: 'receivables_payments_join',
      sql: `EXPLAIN (ANALYZE, FORMAT JSON)
            SELECT r.request_id, r.request_code, COALESCE(SUM(p.amount) FILTER (WHERE p.payment_status = 'CONFIRMED'), 0) AS paid
            FROM hrmss.service_request r
            LEFT JOIN hrmss.payment p ON p.request_id = r.request_id
            WHERE r.request_status IN ('PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE')
            GROUP BY r.request_id`,
    },
    {
      name: 'six_month_tech_aggregation',
      sql: `EXPLAIN (ANALYZE, FORMAT JSON)
            SELECT a.technician_id, count(*) AS total_jobs, AVG(cr.rating) AS avg_rating
            FROM hrmss.technician_assignment a
            JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
            LEFT JOIN hrmss.customer_review cr ON cr.request_id = v.request_id
            WHERE a.created_at >= (now() AT TIME ZONE 'UTC') - interval '180 days'
            GROUP BY a.technician_id`,
    },
  ];

  const results = {};
  for (const q of queries) {
    const [[planRow]] = await sequelize.query(q.sql);
    const plan = planRow['QUERY PLAN'][0];
    const execMs = Number(plan['Execution Time'].toFixed(2));
    const planMs = Number(plan['Planning Time'].toFixed(2));
    results[q.name] = { planMs, execMs };
    assert.ok(execMs < 500, `${q.name} took ${execMs} ms (must be < 500 ms)`);
  }
  console.log('PG_PERF TC-PERF-011', JSON.stringify({ jit: jitRow.jit, queries: results }));
});

// ============================================================================
// TC-PERF-016: Candidate query EXPLAIN ANALYZE on 120 technicians (< 200 ms, indexes, jit=off)
// ============================================================================
test('TC-PERF-016: EXPLAIN ANALYZE of real dispatch candidate SQL on 120 technicians (< 200 ms, indexes used, jit=off)', async () => {
  const [[jitRow]] = await sequelize.query("SELECT current_setting('jit') AS jit;");
  assert.equal(jitRow.jit, 'off');

  const candidateExplain = `
    EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
    WITH
    req AS (
      SELECT r.request_id, r.preferred_time AS t_start,
             COALESCE(r.preferred_time_end, r.preferred_time + interval '2 hours') AS t_end,
             r.service_latitude AS lat, r.service_longitude AS lng, r.preferred_technician_code AS preferred_code
      FROM hrmss.service_request r WHERE r.request_id = :requestId
    ),
    req_cats AS (
      SELECT DISTINCT s.category_id
      FROM hrmss.service_request_service rs
      JOIN hrmss.service s ON s.service_id = rs.service_id
      WHERE rs.request_id = :requestId
    ),
    techs AS (
      SELECT u.user_id, u.employee_code, COALESCE(p.full_name, u.username) AS full_name,
             COALESCE(p.is_accepting_jobs, TRUE) AS accepting
      FROM hrmss.user_account u
      JOIN hrmss.role ro ON ro.role_id = u.role_id AND ro.role_code = 'TECHNICIAN'
      LEFT JOIN hrmss.user_information p ON p.user_id = u.user_id
      WHERE u.account_status = 'ACTIVE' AND COALESCE(p.employment_status, 'active') = 'active'
    ),
    specialty AS (
      SELECT ts.technician_id,
             count(DISTINCT ts.category_id) FILTER (WHERE ts.category_id IN (SELECT category_id FROM req_cats)) AS covered,
             array_agg(DISTINCT ts.category_id) FILTER (WHERE ts.category_id IN (SELECT category_id FROM req_cats)) AS covered_ids
      FROM hrmss.technician_specialty ts GROUP BY ts.technician_id
    ),
    assign_stats AS (
      SELECT a.technician_id,
             count(*) FILTER (WHERE a.assignment_status = 'ACTIVE')::int AS active_jobs,
             max(a.assigned_at) AS last_assigned_at
      FROM hrmss.technician_assignment a GROUP BY a.technician_id
    ),
    busy AS (
      SELECT DISTINCT a.technician_id
      FROM hrmss.technician_assignment a
      JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
      CROSS JOIN req
      WHERE a.assignment_status = 'ACTIVE' AND v.request_id <> req.request_id
        AND req.t_start IS NOT NULL AND v.scheduled_start IS NOT NULL
        AND v.scheduled_start < req.t_end
        AND COALESCE(v.scheduled_end, v.scheduled_start + interval '2 hours') > req.t_start
    ),
    on_shift AS (
      SELECT DISTINCT s.technician_id
      FROM hrmss.technician_shift s CROSS JOIN req
      WHERE s.shift_status = 'AVAILABLE' AND req.t_start IS NOT NULL
        AND s.starts_at <= req.t_start AND s.ends_at > req.t_start
    ),
    declines AS (
      SELECT DISTINCT d.technician_id FROM hrmss.open_request_decline d WHERE d.request_id = :requestId
    ),
    ratings AS (
      SELECT cr.technician_id, avg(cr.rating) AS rating_avg FROM hrmss.customer_review cr GROUP BY cr.technician_id
    )
    SELECT t.user_id, t.employee_code, t.full_name, t.accepting,
           (sp.technician_id IS NOT NULL AND sp.covered = (SELECT count(*) FROM req_cats)) AS specialty_ok,
           COALESCE(st.active_jobs, 0) AS active_jobs,
           (b.technician_id IS NOT NULL) AS time_conflict,
           (sh.technician_id IS NOT NULL OR req.t_start IS NULL) AS on_shift,
           rt.rating_avg
    FROM techs t CROSS JOIN req
    LEFT JOIN specialty sp ON sp.technician_id = t.user_id
    LEFT JOIN assign_stats st ON st.technician_id = t.user_id
    LEFT JOIN busy b ON b.technician_id = t.user_id
    LEFT JOIN declines dc ON dc.technician_id = t.user_id
    LEFT JOIN on_shift sh ON sh.technician_id = t.user_id
    LEFT JOIN ratings rt ON rt.technician_id = t.user_id
    LEFT JOIN hrmss.user_location_state l ON l.user_id = t.user_id AND l.location_sharing_enabled
  `;

  const [[planRow]] = await sequelize.query(candidateExplain, { replacements: { requestId: sampleRequestId } });
  const plan = planRow['QUERY PLAN'][0];
  const execMs = Number(plan['Execution Time'].toFixed(2));
  const planMs = Number(plan['Planning Time'].toFixed(2));
  const rowsReturned = plan.Plan['Actual Rows'];
  const planText = JSON.stringify(plan.Plan);
  const indexScansUsed = /Index Scan|Index Only Scan|Bitmap Index Scan/.test(planText);

  console.log('PG_PERF TC-PERF-016', JSON.stringify({ jit: jitRow.jit, rowsReturned, planMs, execMs, indexScansUsed }));
  assert.ok(rowsReturned >= 120, `Expected >= 120 technicians, got ${rowsReturned}`);
  assert.equal(indexScansUsed, true, 'Candidate SQL must use indexes');
  assert.ok(execMs < 200, `Candidate SQL took ${execMs} ms (must be < 200 ms)`);
});

// ============================================================================
// TC-PERF-025: Reports over 6 months (< 2 s each on real PostgreSQL 16)
// ============================================================================
test('TC-PERF-025: GET /reports/summary, /technicians, /jobs over 6-month range < 2000 ms each', async () => {
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 179 * 86400e3).toISOString().slice(0, 10);
  const headers = { Authorization: `Bearer ${managerToken}` };

  const endpoints = [
    { name: 'summary', url: `${baseUrl}/reports/summary?from=${from}&to=${to}` },
    { name: 'technicians', url: `${baseUrl}/reports/technicians?from=${from}&to=${to}` },
    { name: 'jobs', url: `${baseUrl}/reports/jobs?view=OPEN&page=1&limit=50` },
  ];
  const timings = {};
  for (const ep of endpoints) {
    const times = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const res = await fetch(ep.url, { headers });
      assert.equal(res.status, 200, `GET /reports/${ep.name} failed with ${res.status}`);
      await res.json();
      times.push(performance.now() - t0);
    }
    timings[ep.name] = summarize(times);
    assert.ok(timings[ep.name].max < 2000, `/reports/${ep.name} max ${timings[ep.name].max} ms exceeded 2000 ms`);
  }
  console.log('PG_PERF TC-PERF-025', JSON.stringify({ range: `${from}..${to}`, seededRequests: 600, timings }));
});

// ============================================================================
// TC-PERF-004: Manager/Office dashboard & report load time (200 concurrent users + EXPLAIN ANALYZE)
// ============================================================================
test('TC-PERF-004: Dashboard EXPLAIN ANALYZE + 200 concurrent GET /dashboard < 500 ms p95', async () => {
  const [[planRow]] = await sequelize.query(
    `EXPLAIN (ANALYZE, FORMAT JSON)
     SELECT r.role_code, u.account_status, count(*)::int AS cnt
     FROM hrmss.user_account u JOIN hrmss.role r ON r.role_id = u.role_id
     GROUP BY r.role_code, u.account_status`,
  );
  const explainMs = Number(planRow['QUERY PLAN'][0]['Execution Time'].toFixed(2));
  const headers = { Authorization: `Bearer ${adminToken}` };

  // Warm + 200 concurrent dashboard requests in 4 waves of 50 (real PG 16 + Redis 7 + shared 30s cache)
  const times = [];
  for (let w = 0; w < 4; w++) {
    const chunk = await Promise.all(Array.from({ length: 50 }, async () => {
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/dashboard`, { headers });
      assert.equal(res.status, 200);
      await res.json();
      return performance.now() - t0;
    }));
    times.push(...chunk);
  }
  const stats = summarize(times);
  console.log('PG_PERF TC-PERF-004', JSON.stringify({ explainMs, ...stats }));
  assert.ok(stats.p95 < 500, `Dashboard p95 ${stats.p95} ms exceeded 500 ms`);
});

// ============================================================================
// TC-PERF-008: Concurrent capacity — 200 distinct active sessions mixed workload + docker stats
// ============================================================================
test('TC-PERF-008: 200 distinct active Redis sessions running mixed workload against PG 16 + docker stats', async () => {
  const allSessions = [
    { token: adminToken, path: '/dashboard' },
    { token: managerToken, path: '/dashboard' },
    { token: officeToken, path: '/office/requests/all?page=1&limit=20' },
    ...customerTokens.map((t, i) => ({ token: t, path: i % 2 === 0 ? '/customer/requests?page=1&limit=10' : '/auth/me' })),
    ...techTokens.map((t, i) => ({ token: t, path: i % 2 === 0 ? '/technician/jobs?status=ACTIVE&page=1&limit=10' : '/auth/me' })),
  ];
  assert.equal(allSessions.length, 200, 'Must have exactly 200 distinct active sessions');

  const times = [];
  let okCount = 0;
  // Fire all 200 distinct sessions in 2 waves of 100 concurrent requests
  for (let i = 0; i < 200; i += 100) {
    const chunk = await Promise.all(allSessions.slice(i, i + 100).map(async (s) => {
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}${s.path}`, { headers: { Authorization: `Bearer ${s.token}` } });
      assert.equal(res.status, 200, `${s.path} returned ${res.status}`);
      await res.json();
      okCount += 1;
      return performance.now() - t0;
    }));
    times.push(...chunk);
  }

  const dockerStatsNow = await dockerStats();
  const stats = summarize(times);
  console.log('PG_PERF TC-PERF-008', JSON.stringify({ activeSessions: 200, okCount, ...stats, dockerStats: dockerStatsNow }));
  assert.equal(okCount, 200);
});

// ============================================================================
// TC-PERF-026: Connection pool saturation — 300 VU mixed workload (pool max=10, acquire=10s)
// ============================================================================
test('TC-PERF-026: 300 concurrent mixed HTTP requests with PG pool max=10 produce 0 acquire/query timeouts', async () => {
  const poolRequests = Array.from({ length: 300 }, (_, i) => {
    const mode = i % 5;
    if (mode === 0) return { token: adminToken, path: '/dashboard' };
    if (mode === 1) return { token: officeToken, path: '/office/requests/all?page=1&limit=20' };
    if (mode === 2) return { token: customerTokens[i % customerTokens.length], path: '/customer/requests?page=1&limit=10' };
    if (mode === 3) return { token: techTokens[i % techTokens.length], path: '/technician/jobs?status=ACTIVE&page=1&limit=10' };
    return { token: customerTokens[i % customerTokens.length], path: '/auth/me' };
  });

  const times = [];
  let errors = 0;
  let poolTimeouts = 0;
  // Fire ALL 300 requests simultaneously against pool max=10 via keepAliveAgent!
  await Promise.all(poolRequests.map(async (r) => {
    const t0 = performance.now();
    const { status, body } = await httpGetJson(`${baseUrl}${r.path}`, { Authorization: `Bearer ${r.token}` });
    if (status !== 200) {
      errors += 1;
      if (/acquire|timeout/i.test(JSON.stringify(body))) poolTimeouts += 1;
    }
    times.push(performance.now() - t0);
  }));

  const stats = summarize(times);
  console.log('PG_PERF TC-PERF-026', JSON.stringify({ concurrentVUs: 300, poolMax: 10, errors, poolTimeouts, ...stats }));
  assert.equal(errors, 0, `Expected 0 errors under 300-VU pool saturation, got ${errors}`);
  assert.equal(poolTimeouts, 0, 'Must have 0 pool acquire/query timeout errors');
});

// ============================================================================
// Bổ sung retest 10/12/2026: đo trên PostgreSQL 16 + Redis 7 thật (thay số đo repository trong bộ nhớ ngày 09/12)
// ============================================================================
// Bộ tạo tải chạy trong worker thread (event loop riêng, như k6 là tiến trình riêng): client không chiếm event loop của API.
const LOAD_WORKER = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', async ({ id, calls }) => {
  const out = await Promise.all(calls.map(async (c) => {
    const t0 = performance.now();
    const res = await fetch(c.url, { method: c.method, headers: c.headers, body: c.body });
    const text = await res.text();
    let body = {}; try { body = JSON.parse(text); } catch {}
    return { status: res.status, body, ms: performance.now() - t0 };
  }));
  parentPort.postMessage({ id, out });
});`;
let loadWorker;
let burstSeq = 0;
function burst(calls) {
  loadWorker ??= new Worker(LOAD_WORKER, { eval: true });
  const id = ++burstSeq;
  const payload = calls.map(({ method, url, token, body }) => ({ method, url,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined }));
  return new Promise((resolve, reject) => {
    const onMessage = (m) => { if (m.id === id) { loadWorker.off('message', onMessage); resolve(m.out); } };
    loadWorker.on('message', onMessage);
    loadWorker.once('error', reject);
    loadWorker.postMessage({ id, calls: payload });
  });
}
const call = (method, url, token, body) => ({ method, url, token, body });

const tokenOfTech = (userId) => techTokens[techIds.indexOf(String(userId))];
const tokenOfCustomer = (userId) => customerTokens[customerIds.indexOf(String(userId))];
// Ngày làm việc gần nhất từ ngày mai (bỏ Chủ nhật), giờ VN — nằm trong cửa sổ đặt lịch 7 ngày.
function nextWorkingYmd() {
  for (let d = 1; d <= 6; d++) {
    const ymd = addDaysYmd(vnYmd(), d);
    if (new Date(`${ymd}T12:00:00+07:00`).getUTCDay() !== 0) return ymd;
  }
  throw new Error('No working day found');
}
async function deadlockCount() {
  const { rows: [r] } = await pool.query('SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname = current_database()');
  return r.n;
}

test('TC-PERF-003: customer & office request list/detail on 600 seeded PG requests p95 < 500 ms', async () => {
  const { rows: owned } = await pool.query(
    `SELECT c.user_id, r.request_id FROM hrmss.service_request r JOIN hrmss.customer c ON c.customer_id = r.customer_id
     WHERE r.request_code LIKE 'PERF6M-%' ORDER BY r.request_id LIMIT 50`);
  const run = async (calls) => {
    const res = await burst(calls.map((c) => call('GET', baseUrl + c.path, c.token)));
    assert.deepEqual([...new Set(res.map((r) => r.status))], [200]);
    return summarize(res.map((r) => r.ms));
  };
  const customerList = await run(owned.map((o) => ({ token: tokenOfCustomer(o.user_id), path: '/customer/requests?page=1&limit=10' })));
  const customerDetail = await run(owned.map((o) => ({ token: tokenOfCustomer(o.user_id), path: `/customer/requests/${o.request_id}` })));
  const officeList = await run(Array.from({ length: 50 }, (_, i) => ({ token: officeToken, path: `/office/requests/all?page=${(i % 5) + 1}&limit=20` })));
  const officeDetail = await run(owned.map((o) => ({ token: officeToken, path: `/office/requests/${o.request_id}` })));
  console.log('PG_PERF TC-PERF-003', JSON.stringify({ seededRequests: 600, concurrent: 50, customerList, customerDetail, officeList, officeDetail }));
  for (const s of [customerList, customerDetail, officeList, officeDetail]) assert.ok(s.p95 < 500, `p95 ${s.p95} ms`);
});

test('TC-PERF-005: 20 concurrent create-request + 20 concurrent submit-quotation on PG p95 < 1500 ms', async () => {
  // Tắt tự phân công để chỉ đo phần ghi nhận đơn (TC-PERF-015 đo riêng có auto-dispatch).
  await pool.query(`UPDATE hrmss.system_setting SET setting_value = 'false'::jsonb WHERE setting_key = 'dispatch.auto_assign_enabled'`);
  const ymd = nextWorkingYmd();
  try {
    const creates = await burst(customerIds.slice(0, 20).map((uid, i) => call('POST', `${baseUrl}/customer/requests`, tokenOfCustomer(uid), {
      new_address: { address_text: `${i + 1} Cau Giay, Ha Noi`, contact_name: 'Perf Khach', contact_phone: '0981234567' },
      preferred_time: `${ymd}T09:00:00+07:00`, preferred_time_end: `${ymd}T11:00:00+07:00`,
      items: [{ service_id: Number(serviceRow.service_id), quantity: 1 }],
    })));
    assert.deepEqual([...new Set(creates.map((r) => r.status))], [201], JSON.stringify(creates.find((r) => r.status !== 201)?.body));

    const { rows: jobs } = await pool.query(
      `SELECT DISTINCT ON (a.technician_id) a.assignment_id, a.technician_id
       FROM hrmss.technician_assignment a JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
       JOIN hrmss.service_request r ON r.request_id = v.request_id
       WHERE r.request_code LIKE 'PERF6M-%' AND r.request_status = 'IN_PROGRESS' AND a.assignment_status = 'ACTIVE'
         AND a.technician_id = ANY($1::bigint[])
       ORDER BY a.technician_id, a.assignment_id LIMIT 20`, [techIds]);
    assert.equal(jobs.length, 20);
    const quotes = await burst(jobs.map((j) => call('POST', `${baseUrl}/technician/jobs/${j.assignment_id}/quotation`, tokenOfTech(j.technician_id), {
      items: [{ item_type: 'LABOR', description_snapshot: 'Sua mach dien', quantity: 1, unit_price: 200000 }],
    })));
    assert.deepEqual([...new Set(quotes.map((r) => r.status))], [201], JSON.stringify(quotes.find((r) => r.status !== 201)?.body));
    const createStats = summarize(creates.map((r) => r.ms));
    const quoteStats = summarize(quotes.map((r) => r.ms));
    console.log('PG_PERF TC-PERF-005', JSON.stringify({ createStats, quoteStats }));
    assert.ok(createStats.p95 < 1500 && quoteStats.p95 < 1500);
  } finally {
    await pool.query(`UPDATE hrmss.system_setting SET setting_value = 'true'::jsonb WHERE setting_key = 'dispatch.auto_assign_enabled'`);
  }
});

test('TC-PERF-015: 50 concurrent bookings with real auto-dispatch over 120 PG technicians p95 < 1500 ms', async () => {
  const ymd = nextWorkingYmd();
  // Ca thợ phủ ngày đặt lịch (ngày làm việc kế tiếp có thể > 48 giờ khi gặp Chủ nhật).
  await pool.query(`UPDATE hrmss.technician_shift SET ends_at = (now() AT TIME ZONE 'UTC') + interval '6 days'
    WHERE technician_id IN (SELECT user_id FROM hrmss.user_account WHERE username LIKE 'perf_tech_%')`);
  await pool.query(`UPDATE hrmss.user_location_state SET location_recorded_at = (now() AT TIME ZONE 'UTC'), location_received_at = (now() AT TIME ZONE 'UTC')
    WHERE user_id IN (SELECT user_id FROM hrmss.user_account WHERE username LIKE 'perf_tech_%')`);
  const before = await deadlockCount();
  const res = await burst(Array.from({ length: 50 }, (_, i) => {
    const uid = customerIds[20 + (i % 60)];
    return call('POST', `${baseUrl}/customer/requests`, tokenOfCustomer(uid), {
      new_address: { address_text: `${i + 1} Xuan Thuy, Ha Noi`, contact_name: 'Perf Khach', contact_phone: '0981234567', latitude: 21.03, longitude: 105.81 },
      preferred_time: `${ymd}T${String(14 + (i % 4)).padStart(2, '0')}:00:00+07:00`, preferred_time_end: `${ymd}T${String(15 + (i % 4)).padStart(2, '0')}:30:00+07:00`,
      items: [{ service_id: Number(serviceRow.service_id), quantity: 1 }],
    });
  }));
  assert.deepEqual([...new Set(res.map((r) => r.status))], [201], JSON.stringify(res.find((r) => r.status !== 201)?.body));
  const ids = res.map((r) => r.body.data?.request_id ?? r.body.data?.request?.request_id).filter(Boolean);
  const { rows: [assigned] } = await pool.query(
    `SELECT count(DISTINCT v.request_id)::int AS n FROM hrmss.repair_visit v JOIN hrmss.technician_assignment a ON a.visit_id = v.visit_id
     WHERE v.request_id = ANY($1::bigint[]) AND a.assignment_role = 'LEAD' AND a.assignment_status = 'ACTIVE'`, [ids]);
  const stats = summarize(res.map((r) => r.ms));
  const deadlocks = (await deadlockCount()) - before;
  console.log('PG_PERF TC-PERF-015', JSON.stringify({ bookings: 50, technicians: 120, requestIds: ids.length, autoAssigned: assigned.n, deadlocks, ...stats }));
  assert.equal(deadlocks, 0);
  assert.ok(stats.p95 < 1500, `p95 ${stats.p95} ms`);
});

test('TC-PERF-018: 200 concurrent signed payOS webhooks (150 unique + 50 duplicates) on PG p95 < 500 ms, 0 duplicate, 0 deadlock', async () => {
  const checksum = env.PAYOS_CHECKSUM_KEY;
  assert.ok(checksum, 'PAYOS_CHECKSUM_KEY must be set on the command line (test value)');
  const { rows: [cust] } = await pool.query(`SELECT customer_id, user_id FROM hrmss.customer WHERE customer_name LIKE 'Customer perf_cust_%' ORDER BY customer_id LIMIT 1`);
  const { rows: reqs } = await pool.query(
    `INSERT INTO hrmss.service_request (request_code, customer_id, created_by, request_type, request_source, request_status,
       contact_name_snapshot, contact_phone_snapshot, service_address_snapshot, preferred_time, preferred_time_end, estimated_total, preferred_payment_method)
     SELECT 'PERFPAY-' || lpad(n::text, 4, '0'), $1, $2, 'STANDARD', 'APP', 'PENDING_PAYMENT', 'Perf Customer', '0980000001', '100 Cau Giay, Ha Noi',
            (now() AT TIME ZONE 'UTC') - interval '3 hours', (now() AT TIME ZONE 'UTC') - interval '1 hour', 300000.00, 'BANK_TRANSFER'
     FROM generate_series(1, 150) n RETURNING request_id`, [cust.customer_id, cust.user_id]);
  const reqIds = reqs.map((r) => r.request_id);
  await pool.query(`INSERT INTO hrmss.service_request_service (request_id, service_id, service_name_snapshot, selected_price)
    SELECT unnest($1::bigint[]), $2, $3, $4`, [reqIds, serviceRow.service_id, serviceRow.service_name, serviceRow.base_price]);
  const { rows: pays } = await pool.query(
    `INSERT INTO hrmss.payment (request_id, amount, payment_method, payment_channel, payment_status)
     SELECT unnest($1::bigint[]), 300000.00, 'BANK_TRANSFER', 'ONLINE', 'PENDING' RETURNING payment_id, request_id`, [reqIds]);
  await pool.query(
    `INSERT INTO hrmss.online_payment_transaction (payment_id, request_id, provider, provider_transaction_reference, requested_amount, provider_payload)
     SELECT p.payment_id, p.request_id, 'PAYOS', p.payment_id::text, 300000.00,
            jsonb_build_object('paymentLinkId', 'pl-' || p.payment_id, 'description', 'HR' || p.payment_id, 'amount', 300000)
     FROM hrmss.payment p WHERE p.payment_id = ANY($1::bigint[])`, [pays.map((p) => p.payment_id)]);

  const hook = (p) => {
    const data = { orderCode: Number(p.payment_id), amount: 300000, description: `HR${p.payment_id}`, reference: `FT${p.payment_id}`,
      transactionDateTime: '2026-12-10 01:00:00', paymentLinkId: `pl-${p.payment_id}`, code: '00', desc: 'success' };
    return { code: '00', desc: 'success', success: true, data, signature: signPayosData(data, checksum) };
  };
  const bodies = [...pays.map(hook), ...pays.slice(0, 50).map(hook)];
  const before = await deadlockCount();
  const res = await burst(bodies.map((b) => call('POST', `${baseUrl}/payments/payos/webhook`, null, b)));
  const deadlocks = (await deadlockCount()) - before;
  assert.deepEqual([...new Set(res.map((r) => r.status))], [200], JSON.stringify(res.find((r) => r.status !== 200)?.body));
  const outcomes = res.reduce((acc, r) => ({ ...acc, [r.body.result]: (acc[r.body.result] || 0) + 1 }), {});
  const { rows: [credit] } = await pool.query(
    `SELECT count(*)::int AS rows, count(DISTINCT transaction_reference)::int AS refs FROM hrmss.payment
     WHERE request_id = ANY($1::bigint[]) AND payment_status = 'CONFIRMED' AND transaction_reference LIKE 'PAYOS-%'`, [reqIds]);
  const stats = summarize(res.map((r) => r.ms));
  console.log('PG_PERF TC-PERF-018', JSON.stringify({ webhooks: 200, unique: 150, duplicates: 50, outcomes, creditedRows: credit.rows, distinctRefs: credit.refs, deadlocks, ...stats }));
  assert.equal(credit.rows, 150);
  assert.equal(credit.refs, 150);
  assert.equal(deadlocks, 0);
  assert.ok(stats.p95 < 500, `p95 ${stats.p95} ms`);
});

test('TC-PERF-021: 200 technicians PUT /technician/jobs/location on PG p95 < 300 ms + process/container CPU', async () => {
  // 117 phiên thợ đã có + 83 thợ mới -> 200 thợ đang chia sẻ vị trí.
  const pwHash = await hashPassword('PerfSeed#2026!');
  const { rows: extra } = await pool.query(
    `INSERT INTO hrmss.user_account (role_id, username, email, password_hash, employee_code, account_status, email_verified)
     SELECT r.role_id, 'perf_gps_' || n, 'perf_gps_' || n || '@example.test', $1, 'GPS-' || lpad(n::text, 3, '0'), 'ACTIVE', true
     FROM hrmss.role r CROSS JOIN generate_series(1, 83) AS n WHERE r.role_code = 'TECHNICIAN' RETURNING user_id`, [pwHash]);
  await pool.query(`INSERT INTO hrmss.user_information (user_id, full_name, phone, employment_status, is_accepting_jobs)
    SELECT user_id, 'GPS ' || user_id, '092' || lpad(user_id::text, 7, '0'), 'active', true FROM hrmss.user_account WHERE user_id = ANY($1::bigint[])`,
  [extra.map((u) => u.user_id)]);
  const extraTokens = await Promise.all(extra.map((u) => issueSession(sessionsRef, u.user_id, 'TECHNICIAN')));
  const tokens = [...techTokens, ...extraTokens];
  assert.equal(tokens.length, 200);
  const cpu0 = process.cpuUsage();
  const wall0 = performance.now();
  const res = await burst(tokens.map((tok, i) => call('PUT', `${baseUrl}/technician/jobs/location`, tok, {
    latitude: 21.02 + (i % 20) * 0.001, longitude: 105.80 + Math.floor(i / 20) * 0.001, location_accuracy: 12,
  })));
  const wallMs = performance.now() - wall0;
  const cpu = process.cpuUsage(cpu0);
  const dockerStatsAfter = await dockerStats();
  assert.deepEqual([...new Set(res.map((r) => r.status))], [200], JSON.stringify(res.find((r) => r.status !== 200)?.body));
  const stats = summarize(res.map((r) => r.ms));
  // CPU tiến trình Node (API + client đo cùng tiến trình) trên tổng nhân trong thời gian đợt gửi.
  const nodeCpuPercentOfOneCore = Number((((cpu.user + cpu.system) / 1000) / wallMs * 100).toFixed(1));
  console.log('PG_PERF TC-PERF-021', JSON.stringify({ technicians: 200, ...stats, wallMs: Number(wallMs.toFixed(1)), nodeCpuPercentOfOneCore,
    cores: (await import('node:os')).cpus().length, dockerStatsAfter }));
  assert.ok(stats.p95 < 300, `p95 ${stats.p95} ms`);
});

// Đúng nhịp thiết kế của TC-PERF-021 ("200 technicians PUT /technician/jobs/location every 3 min"): app gửi vị trí 3 phút / lần,
// nên 200 thợ tạo ra 200 lần gửi rải đều trong 180 s (~1 lần / 0,9 s), không phải 200 lần cùng một lúc như test bên trên.
test('TC-PERF-021 (paced as designed): 200 technicians each PUT /technician/jobs/location once within 3 min, p95 < 300 ms, CPU < 50 %', { timeout: 600000 }, async () => {
  const pwHash = await hashPassword('PerfSeed#2026!');
  const { rows: extra } = await pool.query(
    `INSERT INTO hrmss.user_account (role_id, username, email, password_hash, employee_code, account_status, email_verified)
     SELECT r.role_id, 'perf_gpsp_' || n, 'perf_gpsp_' || n || '@example.test', $1, 'GPSP-' || lpad(n::text, 3, '0'), 'ACTIVE', true
     FROM hrmss.role r CROSS JOIN generate_series(1, 83) AS n WHERE r.role_code = 'TECHNICIAN' RETURNING user_id`, [pwHash]);
  await pool.query(`INSERT INTO hrmss.user_information (user_id, full_name, phone, employment_status, is_accepting_jobs)
    SELECT user_id, 'GPSP ' || user_id, '093' || lpad(user_id::text, 7, '0'), 'active', true FROM hrmss.user_account WHERE user_id = ANY($1::bigint[])`,
  [extra.map((u) => u.user_id)]);
  const extraTokens = await Promise.all(extra.map((u) => issueSession(sessionsRef, u.user_id, 'TECHNICIAN')));
  const tokens = [...techTokens, ...extraTokens];
  assert.equal(tokens.length, 200);
  const windowMs = 180000;
  const gap = windowMs / tokens.length;
  const cpu0 = process.cpuUsage();
  const wall0 = performance.now();
  const pending = [];
  for (const [i, tok] of tokens.entries()) {
    // Mỗi thợ gửi 1 lần ở thời điểm riêng trong cửa sổ 3 phút (không chờ lần trước xong).
    const due = wall0 + i * gap;
    await new Promise((r) => setTimeout(r, Math.max(0, due - performance.now())));
    pending.push(burst([call('PUT', `${baseUrl}/technician/jobs/location`, tok, {
      latitude: 21.02 + (i % 20) * 0.001, longitude: 105.80 + Math.floor(i / 20) * 0.001, location_accuracy: 12,
    })]).then(([r]) => r));
  }
  const res = await Promise.all(pending);
  const wallMs = performance.now() - wall0;
  const cpu = process.cpuUsage(cpu0);
  assert.deepEqual([...new Set(res.map((r) => r.status))], [200], JSON.stringify(res.find((r) => r.status !== 200)?.body));
  const stats = summarize(res.map((r) => r.ms));
  const cores = (await import('node:os')).cpus().length;
  // CPU của tiến trình Node (API + bộ tạo tải chạy chung) trong cả cửa sổ 3 phút.
  const nodeCpuPercentOfOneCore = Number((((cpu.user + cpu.system) / 1000) / wallMs * 100).toFixed(2));
  console.log('PG_PERF TC-PERF-021-PACED', JSON.stringify({ technicians: 200, windowMs, ...stats, wallMs: Number(wallMs.toFixed(1)),
    nodeCpuPercentOfOneCore, nodeCpuPercentOfAllCores: Number((nodeCpuPercentOfOneCore / cores).toFixed(2)), cores }));
  assert.ok(stats.p95 < 300, `p95 ${stats.p95} ms`);
  assert.ok(nodeCpuPercentOfOneCore < 50, `CPU ${nodeCpuPercentOfOneCore} % of one core`);
});

test('TC-PERF-024: 100 concurrent GET /dashboard with real PG reports: shared 30 s cache hit ratio > 90 %, p95 < 500 ms', async () => {
  // Dịch vụ dashboard thật + báo cáo thật trên PG; chỉ bọc bộ đếm số lần gọi xuống báo cáo (truy vấn DB).
  const real = createReportsService();
  const calls = { summary: 0, technicians: 0, jobs: 0, openNow: 0 };
  const reports = Object.fromEntries(Object.keys(calls).map((k) => [k, (...a) => { calls[k] += 1; return real[k](...a); }]));
  const dashboardService = createDashboardService({ reports });
  const app = createApp({ sessionService: sessionServiceRef, dashboardService }).listen(0, '127.0.0.1');
  await once(app, 'listening');
  try {
    const url = `http://127.0.0.1:${app.address().port}/api/v1/dashboard`;
    const res = await burst(Array.from({ length: 100 }, () => call('GET', url, managerToken)));
    assert.deepEqual([...new Set(res.map((r) => r.status))], [200]);
    const stats = summarize(res.map((r) => r.ms));
    const cacheHitRatio = Number((((100 - calls.summary) / 100) * 100).toFixed(1));
    console.log('PG_PERF TC-PERF-024', JSON.stringify({ callers: 100, reportCalls: calls, cacheHitRatio, ...stats }));
    assert.ok(cacheHitRatio > 90);
    assert.ok(stats.p95 < 500, `p95 ${stats.p95} ms`);
  } finally {
    app.closeAllConnections();
    await new Promise((r) => app.close(r));
  }
});
