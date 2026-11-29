// Opt-in benchmark for the real technician job list service.
// This fixture runs only inside the uniquely named DB created by `npm run test:full`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { TestDatabase } from '../testing/database.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';

const enabled = Boolean(process.env.PG_TEST_DATABASE_URL)
  && /^hrmss_test_[a-f0-9]{16}$/.test(process.env.DB_NAME ?? '');
const JOBS = 50;
const REPEATS = 5;

test('Benchmark BE: 50 synthetic technician jobs with related collections', { skip: !enabled, timeout: 120_000 }, async (t) => {
  const db = new TestDatabase({ connectionString: process.env.PG_TEST_DATABASE_URL });
  await db.connect();
  const tag = `bench${randomBytes(5).toString('hex')}`;
  const one = async (sql, bind = []) => (await db.query(sql, bind)).rows[0];
  const service = createTechnicianJobsService();

  try {
    const roleUser = async (role, suffix) => {
      const row = await one(`INSERT INTO hrmss.user_account (role_id, username, email, password_hash)
        SELECT role_id, $1::varchar(100), ($1::varchar(100) || '@example.com')::varchar(254), 'synthetic-test-only'
        FROM hrmss.role WHERE role_code = $2::varchar(40)
        RETURNING user_id::text`, [`${tag}_${suffix}`, role]);
      assert.ok(row, `seed role exists: ${role}`);
      await db.query('INSERT INTO hrmss.user_information (user_id, full_name) VALUES ($1, $2)', [row.user_id, `${tag} ${suffix}`]);
      return row.user_id;
    };

    const managerId = await roleUser('MANAGER', 'manager');
    const customerUserId = await roleUser('CUSTOMER', 'customer');
    const technicianId = await roleUser('TECHNICIAN', 'technician');
    const { customer_id: customerId } = await one(`INSERT INTO hrmss.customer (user_id, customer_name, phone)
      VALUES ($1, $2, '0900000000') RETURNING customer_id::text`, [customerUserId, `${tag} customer`]);
    const { service_id: serviceId } = await one('SELECT service_id::text FROM hrmss.service ORDER BY service_id LIMIT 1');
    assert.ok(serviceId, 'seed has at least one service');
    const { material_id: materialId } = await one(`INSERT INTO hrmss.material (material_name, unit_of_measure)
      VALUES ($1, 'piece') RETURNING material_id::text`, [`${tag} material`]);

    await db.query(`INSERT INTO hrmss.service_request
      (request_code, customer_id, created_by, service_address_snapshot, contact_name_snapshot, contact_phone_snapshot, request_status)
      SELECT $1 || '-R' || lpad(n::text, 3, '0'), $2, $3, 'Synthetic test address', 'Synthetic customer', '0900000000', 'IN_PROGRESS'
      FROM generate_series(1, $4) AS n`, [tag.toUpperCase(), customerId, customerUserId, JOBS]);

    await db.query(`INSERT INTO hrmss.service_request_service (request_id, service_id, service_name_snapshot, selected_price)
      SELECT r.request_id, $2, 'Synthetic service', 100000 FROM hrmss.service_request r
      WHERE r.request_code LIKE $1 || '-R%'`, [tag.toUpperCase(), serviceId]);
    await db.query(`INSERT INTO hrmss.request_procedure_step
      (request_id, request_service_id, step_no, title, items)
      SELECT rss.request_id, rss.request_service_id, n, 'Synthetic procedure ' || n, '["check"]'::jsonb
      FROM hrmss.service_request_service rss JOIN hrmss.service_request r USING (request_id)
      CROSS JOIN generate_series(1, 2) AS n WHERE r.request_code LIKE $1 || '-R%'`, [tag.toUpperCase()]);

    await db.query(`INSERT INTO hrmss.repair_visit (request_id, visit_number, visit_status)
      SELECT request_id, 1, 'IN_PROGRESS' FROM hrmss.service_request WHERE request_code LIKE $1 || '-R%'`, [tag.toUpperCase()]);
    await db.query(`INSERT INTO hrmss.technician_assignment (visit_id, technician_id, assigned_by, assignment_status, assignment_source)
      SELECT v.visit_id, $2, $3, 'ACTIVE', 'MANAGER' FROM hrmss.repair_visit v
      JOIN hrmss.service_request r USING (request_id) WHERE r.request_code LIKE $1 || '-R%'`, [tag.toUpperCase(), technicianId, managerId]);

    await db.query(`INSERT INTO hrmss.diagnosis (visit_id, recorded_by, findings)
      SELECT v.visit_id, $2, 'Synthetic diagnosis ' || n FROM hrmss.repair_visit v
      JOIN hrmss.service_request r USING (request_id) CROSS JOIN generate_series(1, 2) AS n
      WHERE r.request_code LIKE $1 || '-R%'`, [tag.toUpperCase(), technicianId]);
    await db.query(`INSERT INTO hrmss.material_usage (visit_id, material_id, recorded_by, used_quantity, notes)
      SELECT v.visit_id, $2, $3, n, 'Synthetic material usage' FROM hrmss.repair_visit v
      JOIN hrmss.service_request r USING (request_id) CROSS JOIN generate_series(1, 2) AS n
      WHERE r.request_code LIKE $1 || '-R%'`, [tag.toUpperCase(), materialId, technicianId]);
    await db.query(`INSERT INTO hrmss.repair_progress_update (visit_id, assignment_id, recorded_by, progress_percent, note)
      SELECT v.visit_id, a.assignment_id, $2, n * 10, 'Synthetic progress' FROM hrmss.repair_visit v
      JOIN hrmss.service_request r USING (request_id)
      JOIN hrmss.technician_assignment a USING (visit_id) CROSS JOIN generate_series(1, 2) AS n
      WHERE r.request_code LIKE $1 || '-R%'`, [tag.toUpperCase(), technicianId]);

    await db.query(`INSERT INTO hrmss.quotation (quotation_code, request_id, created_by, quotation_type, quotation_status)
      SELECT r.request_code || '-Q' || lpad(n::text, 3, '0'), r.request_id, $2,
        CASE WHEN n = 1 THEN 'INITIAL' ELSE 'SUPPLEMENTAL' END, 'DRAFT'
      FROM hrmss.service_request r CROSS JOIN generate_series(1, 2) AS n WHERE r.request_code LIKE $1 || '-R%'`, [tag.toUpperCase(), technicianId]);
    await db.query(`INSERT INTO hrmss.quotation_item (quotation_id, item_type, description_snapshot, quantity, unit_price)
      SELECT q.quotation_id, 'OTHER', 'Synthetic quotation item ' || n, 1, 10000
      FROM hrmss.quotation q JOIN hrmss.service_request r USING (request_id)
      CROSS JOIN generate_series(1, 2) AS n WHERE r.request_code LIKE $1 || '-R%'`, [tag.toUpperCase()]);

    const warmup = await service.listJobs(technicianId, { page: 1, limit: JOBS });
    assert.equal(warmup.items.length, JOBS);
    assert.equal(warmup.pagination.total, JOBS);
    assert.ok(warmup.items.every((job) => job.services.length === 1
      && job.procedure.services[0].steps.length === 2
      && job.quotations.length === 2
      && job.diagnoses.length === 2
      && job.material_usages.length === 2
      && job.progress.length === 2), 'fixture has the expected related rows');

    const samplesMs = [];
    for (let i = 0; i < REPEATS; i += 1) {
      const started = performance.now();
      const result = await service.listJobs(technicianId, { page: 1, limit: JOBS });
      samplesMs.push(Number((performance.now() - started).toFixed(1)));
      assert.equal(result.items.length, JOBS);
      assert.equal(result.pagination.total, JOBS);
    }
    const sorted = [...samplesMs].sort((a, b) => a - b);
    t.diagnostic(`Synthetic 50-job benchmark (ms): ${JSON.stringify({ warmupExcluded: true, samples: samplesMs, median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1) })}`);
  } finally {
    await db.query('DELETE FROM hrmss.service_request WHERE request_code LIKE $1 || \'-R%\'', [tag.toUpperCase()]);
    await db.query(`DELETE FROM hrmss.customer c USING hrmss.user_account u
      WHERE c.user_id = u.user_id AND u.username LIKE $1`, [`${tag}_%`]);
    await db.query('DELETE FROM hrmss.material WHERE material_name = $1', [`${tag} material`]);
    await db.query('DELETE FROM hrmss.user_account WHERE username LIKE $1', [`${tag}_%`]);
    await db.end();
  }
});
