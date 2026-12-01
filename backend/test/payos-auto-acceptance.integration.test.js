// Test tích hợp PostgreSQL thật cho nghiệm thu tự động khi khách trả đủ qua payOS (tài liệu 22/11/2026):
//  - settleAfterWork trên repository Sequelize thật: biên bản PASSED (tài khoản "system", PAYOS_AUTO, ràng buộc PHẦN 30),
//    ngày bảo hành, duyệt kết quả lượt đến, lịch sử trạng thái, điểm hoàn thành.
//  - Đơn trả hỗn hợp (có tiền mặt thợ thu) không tự nghiệm thu; tóm tắt thanh toán đọc đúng đợt bàn giao tiền mặt.
//  - Truy vấn link payOS của đơn / link còn chờ theo thời điểm tạo (tra soát + quét định kỳ).
// Chỉ chạy khi DB_NAME là DB test hrmss_test_* (không bao giờ ghi vào DB đang chạy).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { TestDatabase } from '../testing/database.js';
import { withTransaction } from '../src/db/transaction.js';
import { createBillingOps } from '../src/modules/billing/billing.service.js';
import { createBillingRepository, SYSTEM_USERNAME } from '../src/modules/billing/billing.repository.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';

const enabled = Boolean(process.env.PG_TEST_DATABASE_URL) && /^hrmss_test_[a-f0-9]{16}$/.test(process.env.DB_NAME ?? '');

// Công thức giả: phải trả 300.000đ, điểm hoàn thành 30 (test luồng, không test cách tính tiền).
const fakeFormulas = {
  tierPartDiscount: () => 0, lateDiscount: () => 0,
  amountDue: (i) => (i.request_type === 'WARRANTY' ? 0 : 300000),
  pointsForCompletedOrder: (i) => (i.request_type === 'WARRANTY' ? 0 : 30),
};
const todayVn = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const plusDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ymd = (v) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

test('Tích hợp PostgreSQL: nghiệm thu tự động payOS, đơn hỗn hợp không tự nghiệm thu, truy vấn link payOS', { skip: !enabled }, async () => {
  const db = new TestDatabase({ connectionString: process.env.PG_TEST_DATABASE_URL });
  await db.connect();
  const tag = 'pa' + randomBytes(4).toString('hex');
  const one = async (sql, bind) => (await db.query(sql, bind)).rows[0];
  const all = async (sql, bind) => (await db.query(sql, bind)).rows;
  try {
    // ---------- Tài khoản "Hệ thống" (seed.sql / schema PHẦN 30): khóa, không đăng nhập được ----------
    const system = await one(`SELECT user_id::text, account_status, password_hash FROM hrmss.user_account WHERE username = $1`, [SYSTEM_USERNAME]);
    assert.ok(system, 'seed.sql tạo tài khoản system');
    assert.deepEqual([system.account_status, system.password_hash], ['LOCKED', '!']);

    // ---------- Dữ liệu mẫu ----------
    const user = async (role, name) => (await one(`INSERT INTO hrmss.user_account (role_id, username, email, password_hash)
      SELECT role_id, $1::text, $1::text || '@example.com', 'x' FROM hrmss.role WHERE role_code = $2 RETURNING user_id::text`,
      [`${tag}_${name}`, role])).user_id;
    const manager = await user('MANAGER', 'manager');
    const custUser = await user('CUSTOMER', 'cust');
    const tech = await user('TECHNICIAN', 'tech');
    const { customer_id: customerId } = await one(`INSERT INTO hrmss.customer (user_id, customer_name, phone)
      VALUES ($1, 'Khách test', '0900000000') RETURNING customer_id::text`, [custUser]);
    const request = async (suffix, status = 'PENDING_PAYMENT') => {
      const { request_id: id } = await one(`INSERT INTO hrmss.service_request (request_code, customer_id, created_by,
          service_address_snapshot, contact_name_snapshot, contact_phone_snapshot, request_status, warranty_days)
        VALUES ($1, $2, $3, '1 Phố Test, Hà Nội', 'Khách test', '0900000000', $4, 90) RETURNING request_id::text`,
        [`${tag.toUpperCase()}-${suffix}`, customerId, custUser, status]);
      const { visit_id: visitId } = await one(`INSERT INTO hrmss.repair_visit (request_id, visit_number, visit_status)
        VALUES ($1, 1, 'WORK_COMPLETED') RETURNING visit_id::text`, [id]);
      await db.query(`INSERT INTO hrmss.technician_assignment (visit_id, technician_id, assigned_by, assignment_status,
          assignment_source, assigned_at, ended_at)
        VALUES ($1, $2, $3, 'ENDED', 'MANAGER', (now() AT TIME ZONE 'UTC') - INTERVAL '3 hours', now() AT TIME ZONE 'UTC')`,
        [visitId, tech, manager]);
      return { id, visitId };
    };
    const payment = async (requestId, amount, method, { status = 'CONFIRMED', reference = null, receivedBy = null } = {}) =>
      (await one(`INSERT INTO hrmss.payment (request_id, amount, payment_method, payment_channel, payment_status,
          transaction_reference, received_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING payment_id::text`,
        [requestId, amount, method, method === 'CASH' ? 'DIRECT' : 'ONLINE', status, reference, receivedBy])).payment_id;
    const settle = (requestId) => withTransaction(async (t) => createBillingOps(createBillingRepository(t), {
      formulas: fakeFormulas, notify: noopNotifier,
    }).settleAfterWork(requestId, tech));

    // ---------- A: trả đủ qua payOS sau khi thợ xong -> tự động nghiệm thu ----------
    const a = await request('A');
    await payment(a.id, 300000, 'BANK_TRANSFER', { reference: `PAYOS-${tag}-A` });
    assert.equal(await settle(a.id), 'COMPLETED');
    const reqA = await one(`SELECT request_status, warranty_start_date, warranty_end_date, membership_support_days, membership_support_end_date FROM hrmss.service_request WHERE request_id = $1`, [a.id]);
    assert.equal(reqA.request_status, 'COMPLETED');
    assert.deepEqual([ymd(reqA.warranty_start_date), ymd(reqA.warranty_end_date)], [todayVn(), plusDays(todayVn(), 3)]);
    assert.deepEqual([reqA.membership_support_days, ymd(reqA.membership_support_end_date)], [90, plusDays(todayVn(), 90)]);
    const records = await all(`SELECT acceptance_outcome, customer_confirmation_method, recorded_by::text,
        abs(extract(epoch FROM acceptance_date - (now() AT TIME ZONE 'UTC'))) < 300 AS utc_now FROM hrmss.acceptance_record
      WHERE request_id = $1`, [a.id]);
    assert.deepEqual(records, [{
      acceptance_outcome: 'PASSED', customer_confirmation_method: 'PAYOS_AUTO', recorded_by: system.user_id,
      utc_now: true
    }], 'ngày nghiệm thu lưu theo giờ UTC hiện tại');
    const reviews = await all(`SELECT review_outcome, reviewed_by::text FROM hrmss.repair_result_review WHERE visit_id = $1`, [a.visitId]);
    assert.deepEqual(reviews, [{ review_outcome: 'APPROVED', reviewed_by: system.user_id }]);
    const history = await all(`SELECT previous_status, new_status, changed_by::text FROM hrmss.request_status_history
      WHERE request_id = $1 ORDER BY history_id`, [a.id]);
    assert.deepEqual(history.map((h) => [h.previous_status, h.new_status, h.changed_by]),
      [['PENDING_PAYMENT', 'READY_FOR_ACCEPTANCE', tech], ['READY_FOR_ACCEPTANCE', 'COMPLETED', system.user_id]]);
    const points = await all(`SELECT points_delta FROM hrmss.loyalty_point_transaction WHERE request_id = $1 AND reason_type = 'ORDER_COMPLETED'`, [a.id]);
    assert.deepEqual(points.map((p) => Number(p.points_delta)), [30], 'cộng điểm đúng 1 lần');

    // Ràng buộc PHẦN 30: chỉ 4 cách xác nhận hợp lệ.
    await assert.rejects(
      db.query(
        `INSERT INTO hrmss.acceptance_record
      (request_id, recorded_by, acceptance_outcome, customer_confirmation_method)
     VALUES ($1, $2, 'PASSED', 'BOGUS')`,
        [a.id, manager],
      ),
      (error) =>
        error?.name === 'SequelizeDatabaseError'
        && /chk_acceptance_confirmation_method/.test(error?.original?.constraint ?? error?.message ?? ''),
    );
    // ---------- B: trả hỗn hợp (tiền mặt thợ thu + payOS) -> chờ văn phòng nghiệm thu tay ----------
    const b = await request('B');
    const cash = await payment(b.id, 100000, 'CASH', { receivedBy: tech });
    await payment(b.id, 200000, 'BANK_TRANSFER', { reference: `PAYOS-${tag}-B` });
    assert.equal(await settle(b.id), 'READY_FOR_ACCEPTANCE');
    assert.equal((await all(`SELECT 1 FROM hrmss.acceptance_record WHERE request_id = $1`, [b.id])).length, 0);
    const { handover_id: handoverId } = await one(`INSERT INTO hrmss.collection_handover (technician_id, handover_status)
      VALUES ($1, 'SUBMITTED') RETURNING handover_id::text`, [tech]);
    await db.query(`INSERT INTO hrmss.collection_handover_item (handover_id, payment_id) VALUES ($1, $2)`, [handoverId, cash]);

    const summaries = await createBillingOps(createBillingRepository(), { formulas: fakeFormulas }).paymentSummaries([a.id, b.id]);
    assert.deepEqual(summaries.get(a.id), {
      channel: 'PAYOS', amount_due: 300000, paid_amount: 300000, remaining_amount: 0, paid_in_full: true,
      cash_handover_status: null, cash_held_by_technician: 0, handover_ids: [], auto_accepted: true
    });
    assert.deepEqual(summaries.get(b.id), {
      channel: 'MIXED', amount_due: 300000, paid_amount: 300000, remaining_amount: 0, paid_in_full: true,
      cash_handover_status: 'SUBMITTED', cash_held_by_technician: 100000, handover_ids: [Number(handoverId)], auto_accepted: false
    });

    // ---------- C: link payOS còn chờ tiền (tra soát / quét định kỳ) ----------
    const c = await request('C');
    const pending = await payment(c.id, 300000, 'BANK_TRANSFER', { status: 'PENDING' });
    await db.query(`INSERT INTO hrmss.online_payment_transaction (request_id, payment_id, provider, provider_transaction_reference,
        requested_amount, provider_payload, created_at)
      VALUES ($1, $2, 'PAYOS', $4, 300000, $3::jsonb, (now() AT TIME ZONE 'UTC') - INTERVAL '10 minutes')`,
      [c.id, pending, JSON.stringify({ paymentLinkId: `pl-${tag}`, description: `HR${pending}` }), `${tag}-${pending}`]);
    const repo = createBillingRepository();
    const links = await repo.payosLinksOfRequest(c.id);
    assert.deepEqual(links.map((l) => [String(l.payment_id), l.payment_status, l.provider_payload.paymentLinkId]),
      [[pending, 'PENDING', `pl-${tag}`]]);
    const now = Date.now();
    const window = await repo.pendingPayosLinks({ createdAfter: new Date(now - 24 * 3600e3), createdBefore: new Date(now - 2 * 60e3), limit: 500 });
    assert.ok(window.some((l) => String(l.payment_id) === pending), 'link tạo 10 phút trước nằm trong cửa sổ quét');
    const tooNew = await repo.pendingPayosLinks({ createdAfter: new Date(now - 24 * 3600e3), createdBefore: new Date(now - 20 * 60e3), limit: 500 });
    assert.ok(!tooNew.some((l) => String(l.payment_id) === pending), 'chưa đủ tuổi thì chưa quét');
  } finally {
    await db.end();
  }
});
