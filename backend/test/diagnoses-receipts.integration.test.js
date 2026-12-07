// Test tích hợp PostgreSQL thật cho các thay đổi khớp app 9621d37:
//  1) Khách xem chẩn đoán của thợ: GET /customer/requests/:id trả `diagnoses` (sắp theo lượt đến, giờ ghi), không lộ người ghi.
//  2) Thợ gửi lại đúng nội dung chẩn đoán mới nhất -> không ghi thêm bản trùng.
//  3) Gắn ảnh biên lai linh kiện mua ngoài theo cách app làm (dùng lại ảnh được), chỉ cần ảnh của chính thợ cho lượt đến này.
//  4) Thợ xem ảnh khách gửi lúc đặt đơn (GET /uploads?request_id=).
// Gọi service THẬT (transaction, repository Sequelize) trên DB test do `npm run test:full` tạo.
// Chỉ chạy khi DB_NAME là DB test hrmss_test_*: không bao giờ ghi vào DB đang chạy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { TestDatabase } from '../testing/database.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { toCustomerRequestDetail, toCustomerRequestSummary } from '../src/modules/customer-requests/customer-requests.mapper.js';
import { createUploadsRepository } from '../src/modules/uploads/uploads.repository.js';

// Chạy không cần DB: hình dạng DTO chẩn đoán cho khách.
test('toCustomerRequestDetail: diagnoses chỉ gồm nội dung cho khách, đơn chưa có chẩn đoán -> []', () => {
  const row = {
    request_id: '7', request_code: 'REQ-7', request_status: 'IN_PROGRESS', items: [], visits: [], quotations: [],
    diagnoses: [{
      diagnosis_id: '12', visit_id: '99', recorded_by: '54', visit: { visit_number: '2' },
      symptoms: 'Rò gas (Sửa chữa)', findings: 'Rò rắc co', repair_recommendation: null, recorded_at: '2026-11-20T02:00:00.000Z',
    }],
  };
  assert.deepEqual(toCustomerRequestDetail(row).diagnoses, [{
    diagnosis_id: 12, visit_number: 2, symptoms: 'Rò gas (Sửa chữa)', findings: 'Rò rắc co',
    repair_recommendation: null, recorded_at: '2026-11-20T02:00:00.000Z',
  }]);
  assert.deepEqual(toCustomerRequestDetail({ ...row, diagnoses: undefined }).diagnoses, []);
  // Thợ check-in trễ: app khách hiện số phút trễ cạnh khoản bồi thường.
  const late = toCustomerRequestSummary({ ...row, late_minutes: '12', late_tier: 'soft' });
  assert.deepEqual([late.late_minutes, late.late_tier], [12, 'soft']);
  assert.deepEqual([toCustomerRequestSummary(row).late_minutes, toCustomerRequestSummary(row).late_tier], [null, null]);
  assert.ok(!('diagnoses' in toCustomerRequestSummary(row)), 'danh sách đơn giữ nhẹ, chỉ chi tiết mới có chẩn đoán');
});

const enabled = Boolean(process.env.PG_TEST_DATABASE_URL) && /^hrmss_test_[a-f0-9]{16}$/.test(process.env.DB_NAME ?? '');
const rejectsWith = (promise, expected) => assert.rejects(promise, (e) => {
  assert.equal(e?.code, expected, `${e?.code}: ${e?.message}`);
  return true;
});

test('Tích hợp PostgreSQL: khách xem chẩn đoán, chẩn đoán gửi lặp, biên lai mua ngoài', { skip: !enabled }, async (t) => {
  const db = new TestDatabase({ connectionString: process.env.PG_TEST_DATABASE_URL });
  await db.connect();
  const tag = 'dx' + randomBytes(4).toString('hex');
  const one = async (sql, bind) => (await db.query(sql, bind)).rows[0];
  const all = async (sql, bind) => (await db.query(sql, bind)).rows;
  try {
    // ---------- Dữ liệu mẫu: khách, thợ, đơn có 2 lượt đến (lượt 2 đang sửa, phân công ACTIVE) ----------
    const { service_id: serviceId } = await one('SELECT service_id::text FROM hrmss.service ORDER BY service_id LIMIT 1');
    const user = async (role, name) => {
      const row = await one(`INSERT INTO hrmss.user_account (role_id, username, email, password_hash)
        SELECT role_id, $1::text, $1::text || '@example.com', 'x' FROM hrmss.role WHERE role_code = $2 RETURNING user_id::text`,
      [`${tag}_${name}`, role]);
      await db.query('INSERT INTO hrmss.user_information (user_id, full_name) VALUES ($1, $2)', [row.user_id, `${name} ${tag}`]);
      return row.user_id;
    };
    const manager = await user('MANAGER', 'manager');
    const custUser = await user('CUSTOMER', 'cust');
    const otherCustUser = await user('CUSTOMER', 'other');
    const tech = await user('TECHNICIAN', 'tech');
    const { customer_id: customerId } = await one(`INSERT INTO hrmss.customer (user_id, customer_name, phone)
      VALUES ($1, 'Khách test', '0900000000') RETURNING customer_id::text`, [custUser]);
    await db.query(`INSERT INTO hrmss.customer (user_id, customer_name, phone) VALUES ($1, 'Khách khác', '0900000001')`, [otherCustUser]);

    const { request_id: requestId } = await one(`INSERT INTO hrmss.service_request (request_code, customer_id, created_by,
        service_address_snapshot, contact_name_snapshot, contact_phone_snapshot, request_status)
      VALUES ($1, $2, $3, '1 Phố Test, Hà Nội', 'Khách test', '0900000000', 'IN_PROGRESS') RETURNING request_id::text`,
    [`${tag.toUpperCase()}-1`, customerId, custUser]);
    await db.query(`INSERT INTO hrmss.service_request_service (request_id, service_id, service_name_snapshot, selected_price)
      VALUES ($1, $2, 'Dịch vụ test', 100000)`, [requestId, serviceId]);
    const visit = async (no, status) => (await one(`INSERT INTO hrmss.repair_visit (request_id, visit_number, visit_status)
      VALUES ($1, $2, $3) RETURNING visit_id::text`, [requestId, no, status])).visit_id;
    const visit1 = await visit(1, 'WORK_COMPLETED');
    const visit2 = await visit(2, 'IN_PROGRESS');
    const { assignment_id: jobId } = await one(`INSERT INTO hrmss.technician_assignment (visit_id, technician_id, assigned_by,
        assignment_status, assignment_source, started_at)
      VALUES ($1, $2, $3, 'ACTIVE', 'MANAGER', (statement_timestamp() AT TIME ZONE 'UTC') - INTERVAL '1 hour')
      RETURNING assignment_id::text`, [visit2, tech, manager]);

    const techJobs = createTechnicianJobsService();
    const customerRequests = createCustomerRequestsService();
    const countDiagnoses = async (visitId) =>
      Number((await one('SELECT COUNT(*)::int AS n FROM hrmss.diagnosis WHERE visit_id = $1', [visitId])).n);

    // ---------- #2 Chẩn đoán gửi lặp không tạo bản trùng ----------
    const d1 = {
      symptoms: 'Hỏng tụ nguồn (Thay thế), Rò gas (Sửa chữa)',
      findings: 'Tụ nguồn phồng, rò gas ở rắc co dàn nóng',
      repair_recommendation: 'Thay tụ nguồn, hàn lại rắc co và nạp gas',
      needs_quotation: true,
    };
    await techJobs.submitDiagnosis(tech, jobId, d1);
    assert.equal(await countDiagnoses(visit2), 1);
    assert.equal((await one('SELECT request_status FROM hrmss.service_request WHERE request_id = $1', [requestId])).request_status,
      'DIAGNOSED_PENDING_QUOTATION');
    const again = await techJobs.submitDiagnosis(tech, jobId, d1);
    assert.equal(await countDiagnoses(visit2), 1, 'gửi lại đúng nội dung bản mới nhất -> không ghi thêm');
    assert.equal(again.job.diagnoses.length, 1);
    assert.ok(!('recorded_by' in again.job.diagnoses[0]), 'không trả người ghi ra app');
    const d2 = { ...d1, findings: 'Tụ nguồn phồng; rắc co nứt, cần thay rắc co mới', needs_quotation: false };
    await techJobs.submitDiagnosis(tech, jobId, d2);
    assert.equal(await countDiagnoses(visit2), 2, 'nội dung khác -> bản mới');
    await techJobs.submitDiagnosis(tech, jobId, d1);
    assert.equal(await countDiagnoses(visit2), 3, 'giống bản cũ nhưng không phải bản mới nhất -> vẫn ghi');

    // Chẩn đoán của lượt 1 ghi SAU (id lớn hơn) nhưng phải đứng TRƯỚC vì thuộc lượt đến trước.
    await db.query(`INSERT INTO hrmss.diagnosis (visit_id, recorded_by, symptoms, findings, repair_recommendation, recorded_at)
      VALUES ($1, $2, 'Máy kêu to', 'Quạt dàn nóng lệch trục', 'Cân chỉnh quạt', '2026-01-01 03:00:00')`, [visit1, tech]);

    // ---------- #1 Khách xem chẩn đoán ----------
    const { request: detail } = await customerRequests.getRequestDetail(custUser, requestId);
    assert.deepEqual(detail.diagnoses.map((d) => [d.visit_number, d.findings]), [
      [1, 'Quạt dàn nóng lệch trục'],
      [2, d1.findings],
      [2, d2.findings],
      [2, d1.findings],
    ]);
    assert.deepEqual(Object.keys(detail.diagnoses[0]).sort(),
      ['diagnosis_id', 'findings', 'recorded_at', 'repair_recommendation', 'symptoms', 'visit_number']);
    assert.equal(detail.diagnoses[1].symptoms, d1.symptoms);
    assert.equal(detail.diagnoses[1].repair_recommendation, d1.repair_recommendation);
    assert.equal(detail.diagnoses[0].recorded_at, '2026-01-01T03:00:00.000Z');
    await rejectsWith(customerRequests.getRequestDetail(otherCustUser, requestId), 'REQUEST_NOT_FOUND');

    // ---------- #3 Biên lai linh kiện mua ngoài ----------
    const { quotation_id: quotationId } = await one(`INSERT INTO hrmss.quotation (quotation_code, request_id, created_by,
        quotation_type, quotation_status, total_amount, customer_decision)
      VALUES ($1, $2, $3, 'SUPPLEMENTAL', 'APPROVED', 350000, 'APPROVED') RETURNING quotation_id::text`,
    [`QT-${tag}`, requestId, tech]);
    const line = async (name, price) => (await one(`INSERT INTO hrmss.quotation_item (quotation_id, item_type, description_snapshot,
        quantity, unit_price, is_external_purchase)
      VALUES ($1, 'MATERIAL', $2, 1, $3, TRUE) RETURNING quotation_item_id::text`, [quotationId, name, price])).quotation_item_id;
    const capLine = await line('Tụ nguồn 400V mua ngoài', 150000);
    const valveLine = await line('Rắc co đồng 6.35 mua ngoài', 200000);
    const photo = async (visitId, type) => (await one(`INSERT INTO hrmss.attachment (visit_id, uploaded_by, evidence_type,
        original_file_name, storage_reference, mime_type)
      VALUES ($1, $2, $3, 'anh.jpg', $4, 'image/jpeg') RETURNING attachment_id::text`,
    [visitId, tech, type, `hrmss/test/${tag}/${randomBytes(4).toString('hex')}.jpg`])).attachment_id;
    const capReceipt = await photo(visit2, 'DOCUMENT');
    const valveReceipt = await photo(visit2, 'DOCUMENT');
    const handoverPhoto = await photo(visit2, 'AFTER_REPAIR');
    const oldVisitDoc = await photo(visit1, 'DOCUMENT');

    const attach = (itemId, attachmentId) => techJobs.attachReceipt(tech, jobId, itemId, { attachment_id: attachmentId });
    const receiptOf = async (itemId) =>
      (await one('SELECT receipt_attachment_id::text AS r FROM hrmss.quotation_item WHERE quotation_item_id = $1', [itemId])).r;

    // Theo app: attachment_id dạng số; app tự gắn lại có thể dùng lại ảnh hoặc ảnh không phải DOCUMENT -> backend nhận.
    await attach(capLine, Number(capReceipt));
    assert.equal(await receiptOf(capLine), capReceipt);
    await attach(valveLine, capReceipt);
    assert.equal(await receiptOf(valveLine), capReceipt, 'một hóa đơn cho nhiều linh kiện');
    await attach(valveLine, handoverPhoto);
    assert.equal(await receiptOf(valveLine), handoverPhoto);
    // Giữ luật cũ: ảnh phải do chính thợ tải cho lượt đến đang làm.
    await rejectsWith(attach(valveLine, oldVisitDoc), 'INVALID_PHOTO');
    await attach(valveLine, valveReceipt);
    const receipts = await all(`SELECT quotation_item_id::text AS id, receipt_attachment_id::text AS r FROM hrmss.quotation_item
      WHERE quotation_id = $1 ORDER BY quotation_item_id`, [quotationId]);
    assert.deepEqual(receipts.map((x) => [x.id, x.r]), [[capLine, capReceipt], [valveLine, valveReceipt]]);

    // ---------- #4 Thợ xem ảnh khách gửi lúc đặt đơn (GET /uploads?request_id=) ----------
    const uploads = createUploadsRepository();
    const { attachment_id: custPhoto } = await one(`INSERT INTO hrmss.attachment (request_id, uploaded_by, original_file_name,
        storage_reference, mime_type) VALUES ($1, $2, 'khach.jpg', $3, 'image/jpeg') RETURNING attachment_id::text`,
    [requestId, custUser, `hrmss/test/${tag}/khach.jpg`]);
    const otherTech = await user('TECHNICIAN', 'tech2');
    assert.equal(await uploads.technicianOnRequest(tech, requestId), true, 'thợ đang làm (ACTIVE)');
    assert.equal(await uploads.technicianOnRequest(otherTech, requestId), false, 'thợ không được giao');
    const customerRows = await uploads.listAttachments({ requestId, customerOnly: true });
    assert.deepEqual(customerRows.map((r) => String(r.attachment_id)), [custPhoto], 'chỉ ảnh khách, không lẫn ảnh các lượt đến');
    assert.ok((await uploads.listAttachments({ requestId })).length > 1, 'khách xem theo đơn vẫn thấy cả ảnh thợ');
    await db.query(`UPDATE hrmss.technician_assignment SET assignment_status = 'ENDED', ended_at = statement_timestamp() AT TIME ZONE 'UTC'
      WHERE assignment_id = $1`, [jobId]);
    assert.equal(await uploads.technicianOnRequest(tech, requestId), true, 'đã làm xong (ENDED) vẫn xem được');
    await db.query(`UPDATE hrmss.technician_assignment SET assignment_status = 'CANCELLED' WHERE assignment_id = $1`, [jobId]);
    assert.equal(await uploads.technicianOnRequest(tech, requestId), false, 'đã trả việc (CANCELLED) thì không');

    await t.test('Chuyển tham chiếu biên lai sang VPS giữ nguyên liên kết báo giá', async () => {
      const legacyRef = `cloudinary:v1/hrmss/visits/${visit2}/${tag}.jpg`;
      await db.query('UPDATE hrmss.attachment SET storage_reference = $1 WHERE attachment_id = $2', [legacyRef, capReceipt]);
      const rows = await uploads.listCloudinaryAttachments('0', 100);
      const row = rows.find((entry) => String(entry.attachment_id) === capReceipt);
      assert.equal(row?.storage_reference, legacyRef);

      const stored = {
        storage_key: `attachments/migrated/${capReceipt}/00000000-0000-4000-8000-000000000001.webp`,
        mime_type: 'image/webp',
        file_size: 123,
      };
      assert.equal(await uploads.replaceAttachmentStorage(row, stored), true);
      assert.equal(await uploads.replaceAttachmentStorage(row, stored), false);
      assert.ok(!(await uploads.listCloudinaryAttachments('0', 100)).some((entry) => String(entry.attachment_id) === capReceipt));
      const replacement = await uploads.findAttachmentById(capReceipt);
      assert.deepEqual([replacement.storage_reference, replacement.mime_type, Number(replacement.file_size)],
        [stored.storage_key, 'image/webp', 123]);
      assert.equal(await receiptOf(capLine), capReceipt);
    });
  } finally {
    await db.end();
  }
});
