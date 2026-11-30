// Test tích hợp PostgreSQL thật cho: sắp xếp đơn văn phòng (SUC-025), sửa chẩn đoán (SUC-044), gia hạn lượt đến,
// ca làm việc + lịch theo ngày (SUC-038), lượt tái khám (SUC-076 → 078).
// Gọi service THẬT (transaction, repository, dispatch SQL, notifier) trên DB test do `npm run test:full` tạo.
// Chỉ chạy khi DB_NAME là DB test hrmss_test_* (service dùng kết nối mặc định theo DB_NAME): không bao giờ ghi vào DB đang chạy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { TestDatabase } from '../testing/database.js';
import { createOfficeRequestsService } from '../src/modules/office-requests/office-requests.service.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { createOfficeReviewsService } from '../src/modules/office-reviews/office-reviews.service.js';
import { createTechnicianShiftsService } from '../src/modules/technician-shifts/technician-shifts.service.js';
import { createFollowUpVisitsService } from '../src/modules/follow-up-visits/follow-up-visits.service.js';

const enabled = Boolean(process.env.PG_TEST_DATABASE_URL) && /^hrmss_test_[a-f0-9]{16}$/.test(process.env.DB_NAME ?? '');

const DAY = 86_400_000;
const vnDay = (ms) => new Date(ms + 7 * 3600_000).toISOString().slice(0, 10);
// Ngày VN cách hôm nay `offset` ngày, giờ `hh:mm` VN -> Date.
const at = (offset, hhmm) => new Date(`${vnDay(Date.now() + offset * DAY)}T${hhmm}:00+07:00`);
// Cột TIMESTAMP WITHOUT TIME ZONE lưu giờ UTC; bind Date thô thì pg gửi giờ máy kèm +07:00 và Postgres bỏ offset -> lệch 7 giờ.
const utc = (d) => (d ? d.toISOString().replace('T', ' ').replace('Z', '') : null);
const code = (e, expected) => { assert.equal(e?.code, expected, `${e?.code}: ${e?.message}`); return true; };

test('Tích hợp PostgreSQL: sắp xếp, sửa chẩn đoán, gia hạn, ca làm việc, tái khám', { skip: !enabled }, async () => {
  const db = new TestDatabase({ connectionString: process.env.PG_TEST_DATABASE_URL });
  await db.connect();
  const tag = 'it' + randomBytes(4).toString('hex');
  const one = async (sql, bind) => (await db.query(sql, bind)).rows[0];
  const all = async (sql, bind) => (await db.query(sql, bind)).rows;
  try {
    // ---------- Dữ liệu mẫu ----------
    const { service_id: serviceId, category_id: categoryId } = await one(
      'SELECT service_id::text, category_id::text FROM hrmss.service ORDER BY service_id LIMIT 1');
    const user = async (role, name, employeeCode = null) => {
      const row = await one(`INSERT INTO hrmss.user_account (role_id, username, email, password_hash, employee_code)
        SELECT role_id, $1::text, $1::text || '@example.com', 'x', $2::text FROM hrmss.role WHERE role_code = $3 RETURNING user_id::text`,
      [`${tag}_${name}`, employeeCode, role]);
      await db.query('INSERT INTO hrmss.user_information (user_id, full_name) VALUES ($1, $2)', [row.user_id, `${name} ${tag}`]);
      return row.user_id;
    };
    const manager = await user('MANAGER', 'manager');
    const custUser = await user('CUSTOMER', 'cust');
    const techA = await user('TECHNICIAN', 'techa', `${tag}A`);
    const techB = await user('TECHNICIAN', 'techb', `${tag}B`);
    const techC = await user('TECHNICIAN', 'techc', `${tag}C`);
    for (const t of [techA, techB, techC]) {
      await db.query('INSERT INTO hrmss.technician_specialty (technician_id, category_id, maintained_by) VALUES ($1, $2, $3)', [t, categoryId, manager]);
    }
    const { customer_id: customerId } = await one(`INSERT INTO hrmss.customer (user_id, customer_name, phone)
      VALUES ($1, 'Khách test', '0900000000') RETURNING customer_id::text`, [custUser]);

    // Đơn + lượt đến 1 (+ phân công nếu có thợ).
    const makeRequest = async (suffix, { status = 'IN_PROGRESS', preferred = null, visitStatus = 'IN_PROGRESS', tech = null,
      start = null, end = null } = {}) => {
      const r = await one(`INSERT INTO hrmss.service_request (request_code, customer_id, created_by, service_address_snapshot,
          contact_name_snapshot, contact_phone_snapshot, request_status, preferred_time)
        VALUES ($1, $2, $3, '1 Phố Test, Hà Nội', 'Khách test', '0900000000', $4, $5) RETURNING request_id::text`,
      [`${tag.toUpperCase()}-${suffix}`, customerId, custUser, status, utc(preferred)]);
      await db.query(`INSERT INTO hrmss.service_request_service (request_id, service_id, service_name_snapshot, selected_price)
        VALUES ($1, $2, 'Dịch vụ test', 100000)`, [r.request_id, serviceId]);
      const v = await one(`INSERT INTO hrmss.repair_visit (request_id, visit_number, visit_status, scheduled_start, scheduled_end)
        VALUES ($1, 1, $2, $3, $4) RETURNING visit_id::text`, [r.request_id, visitStatus, utc(start ?? preferred), utc(end)]);
      let assignmentId = null;
      if (tech) {
        ({ assignment_id: assignmentId } = await one(`INSERT INTO hrmss.technician_assignment (visit_id, technician_id, assigned_by,
            assignment_status, assignment_source, started_at)
          VALUES ($1, $2, $3, 'ACTIVE', 'MANAGER', $4) RETURNING assignment_id::text`,
        [v.visit_id, tech, manager, visitStatus === 'IN_PROGRESS' ? utc(new Date(Date.now() - 3600_000)) : null]));
      }
      return { requestId: r.request_id, visitId: v.visit_id, assignmentId };
    };

    const officeRequests = createOfficeRequestsService();
    const techJobs = createTechnicianJobsService();
    const officeReviews = createOfficeReviewsService();
    const shifts = createTechnicianShiftsService();
    const followUps = createFollowUpVisitsService();

    // ---------- #2 Sắp xếp danh sách đơn văn phòng ----------
    await makeRequest('S1', { status: 'RECEIVED', preferred: at(3, '10:00'), visitStatus: 'SCHEDULED' });
    await makeRequest('S2', { status: 'RECEIVED', preferred: null, visitStatus: 'SCHEDULED' });
    await makeRequest('S3', { status: 'RECEIVED', preferred: at(2, '10:00'), visitStatus: 'SCHEDULED' });
    const sorted = async (order) => (await officeRequests.listRequests({ search: `${tag.toUpperCase()}-S`, sort: 'preferred_time', order }))
      .items.map((i) => i.request_code.slice(-2));
    assert.deepEqual(await sorted('asc'), ['S3', 'S1', 'S2'], 'tăng dần, đơn không có giờ hẹn xếp cuối');
    assert.deepEqual(await sorted('desc'), ['S1', 'S3', 'S2'], 'giảm dần, đơn không có giờ hẹn vẫn xếp cuối');
    const byCode = await officeRequests.listRequests({ search: `${tag.toUpperCase()}-S`, sort: 'request_code', order: 'asc', limit: '2', page: '2' });
    assert.deepEqual([byCode.items.map((i) => i.request_code.slice(-2)), byCode.pagination.total], [['S3'], 3], 'phân trang theo mã đơn');

    // ---------- #3 Sửa chẩn đoán ----------
    const d = await makeRequest('D1', { status: 'IN_PROGRESS', preferred: at(0, '08:00'), tech: techA, start: at(0, '08:00'), end: at(0, '10:00') });
    const diag = await techJobs.submitDiagnosis(techA, d.assignmentId, { symptoms: 'Không lạnh', findings: 'Hết gas lạnh' });
    const diagnosisId = diag.job.diagnoses[0].diagnosis_id;
    assert.ok(diagnosisId, 'job.diagnoses[] có diagnosis_id');
    const before = (await one('SELECT updated_at FROM hrmss.diagnosis WHERE diagnosis_id = $1', [diagnosisId])).updated_at;
    const upd = await techJobs.updateDiagnosis(techA, d.assignmentId, String(diagnosisId), { findings: 'Hở ống đồng dàn nóng', repair_recommendation: null });
    assert.equal(upd.job.diagnoses[0].findings, 'Hở ống đồng dàn nóng');
    // So updated_at trước / sau (không so với created_at: giờ DB và giờ máy chạy app có thể lệch nhau).
    const row = await one('SELECT symptoms, findings, repair_recommendation, updated_at FROM hrmss.diagnosis WHERE diagnosis_id = $1', [diagnosisId]);
    assert.deepEqual([row.symptoms, row.findings, row.repair_recommendation], ['Không lạnh', 'Hở ống đồng dàn nóng', null]);
    assert.notEqual(row.updated_at.getTime(), before.getTime(), 'updated_at được cập nhật');
    assert.equal((await one('SELECT request_status FROM hrmss.service_request WHERE request_id = $1', [d.requestId])).request_status, 'IN_PROGRESS');
    await assert.rejects(techJobs.updateDiagnosis(techB, d.assignmentId, String(diagnosisId), { findings: 'Thợ khác sửa' }), (e) => code(e, 'JOB_NOT_FOUND'));
    await assert.rejects(techJobs.updateDiagnosis(techA, d.assignmentId, '999999999', { findings: 'Không tồn tại' }), (e) => code(e, 'DIAGNOSIS_NOT_FOUND'));

    // ---------- Gia hạn lượt đến ----------
    const e1 = await makeRequest('E1', { preferred: at(0, '08:00'), tech: techA, start: at(0, '08:00'), end: at(0, '23:00') });
    const proposed = at(1, '12:00');
    const ext = await techJobs.requestExtension(techA, e1.assignmentId, { reason: 'Chờ linh kiện', proposed_end: proposed.toISOString() });
    assert.equal(ext.job.visit.extension.status, 'PENDING');
    await assert.rejects(techJobs.requestExtension(techA, e1.assignmentId, { reason: 'Gửi lần nữa' }), (e) => code(e, 'EXTENSION_ALREADY_PENDING'));
    const pending = await officeReviews.listExtensions({ status: 'PENDING', limit: '100' });
    const item = pending.items.find((i) => String(i.request_id) === e1.requestId);
    assert.ok(item, 'đề nghị có trong danh sách chờ duyệt');
    assert.equal(item.technician.technician_id, Number(techA));
    const approved = await officeReviews.decideExtension(manager, e1.requestId, { decision: 'APPROVED' });
    assert.equal(approved.scheduled_end, proposed.toISOString());
    const visitE1 = await one(`SELECT scheduled_end, extension_status, extension_decided_by::text FROM hrmss.repair_visit WHERE visit_id = $1`, [e1.visitId]);
    assert.deepEqual([visitE1.scheduled_end.toISOString(), visitE1.extension_status, visitE1.extension_decided_by], [proposed.toISOString(), 'APPROVED', manager]);
    const hist = await all(`SELECT old_start, old_end, new_start, new_end, assignment_id::text, reason FROM hrmss.schedule_change_history WHERE visit_id = $1`, [e1.visitId]);
    assert.equal(hist.length, 1);
    assert.deepEqual([hist[0].old_end.toISOString(), hist[0].new_end.toISOString(), hist[0].assignment_id], [at(0, '23:00').toISOString(), proposed.toISOString(), e1.assignmentId]);
    assert.ok((await all(`SELECT 1 FROM hrmss.notification WHERE request_id = $1 AND notification_type IN ('EXTENSION_APPROVED', 'SCHEDULE_EXTENDED')`, [e1.requestId])).length === 2);
    // Đề nghị lần 2 (sau khi đã quyết) bị từ chối: lịch giữ nguyên.
    await techJobs.requestExtension(techA, e1.assignmentId, { reason: 'Cần thêm một buổi' });
    await assert.rejects(officeReviews.decideExtension(manager, e1.requestId, { decision: 'APPROVED' }), (e) => code(e, 'VALIDATION_ERROR'));
    await officeReviews.decideExtension(manager, e1.requestId, { decision: 'REJECTED', note: 'Khách không đồng ý' });
    assert.equal((await one('SELECT extension_status FROM hrmss.repair_visit WHERE visit_id = $1', [e1.visitId])).extension_status, 'REJECTED');
    assert.equal((await all('SELECT 1 FROM hrmss.schedule_change_history WHERE visit_id = $1', [e1.visitId])).length, 1);
    // Lượt đến chưa có giờ kết thúc: lịch sử ghi cặp giờ cũ trống (ràng buộc chk_schedule_change_intervals).
    const e2 = await makeRequest('E2', { preferred: at(0, '08:00'), tech: techB, start: at(0, '08:00'), end: null });
    await techJobs.requestExtension(techB, e2.assignmentId, { reason: 'Chờ linh kiện' });
    await officeReviews.decideExtension(manager, e2.requestId, { decision: 'APPROVED', scheduled_end: at(1, '09:00').toISOString() });
    const h2 = await one('SELECT old_start, old_end, new_start FROM hrmss.schedule_change_history WHERE visit_id = $1', [e2.visitId]);
    assert.deepEqual([h2.old_start, h2.old_end, h2.new_start.toISOString()], [null, null, at(0, '08:00').toISOString()]);

    // ---------- Ca làm việc + lịch theo ngày ----------
    // Tránh Chủ nhật và ngày lễ cố định để scheduleFollowUp / rescheduleFollowUp không bị chặn bởi NON_WORKING_DAY.
    const isNonWorking = (offset) => {
      const d = new Date(Date.now() + offset * DAY + 7 * 3600_000);
      return d.getUTCDay() === 0 || ['01-01', '04-30', '05-01', '09-02'].includes(d.toISOString().slice(5, 10));
    };
    const workOffset = [2, 3, 4, 5].find((o) => !isNonWorking(o));
    const day2 = vnDay(Date.now() + workOffset * DAY);
    const s1 = await shifts.createShift(manager, { technician_id: techA, starts_at: at(workOffset, '08:00').toISOString(), ends_at: at(workOffset, '17:00').toISOString() });
    assert.equal(s1.shift.technician.technician_id, Number(techA));
    await assert.rejects(shifts.createShift(manager, { technician_id: techA, starts_at: at(workOffset, '16:00').toISOString(), ends_at: at(workOffset, '20:00').toISOString() }),
      (e) => code(e, 'SHIFT_OVERLAP'));
    const s2 = await shifts.createShift(manager, { technician_id: techA, starts_at: at(workOffset, '17:00').toISOString(), ends_at: at(workOffset, '20:00').toISOString(),
      shift_status: 'UNAVAILABLE', status_reason: 'Đi học' });
    await assert.rejects(shifts.createShift(manager, { technician_id: custUser, starts_at: at(workOffset, '08:00').toISOString(), ends_at: at(workOffset, '09:00').toISOString() }),
      (e) => code(e, 'TECHNICIAN_NOT_FOUND'));
    await assert.rejects(shifts.updateShift(manager, String(s2.shift.shift_id), { shift_status: 'CANCELLED' }), (e) => code(e, 'VALIDATION_ERROR'));
    await shifts.updateShift(manager, String(s2.shift.shift_id), { shift_status: 'CANCELLED', status_reason: 'Đổi lịch học' });
    const s3 = await shifts.createShift(manager, { technician_id: techA, starts_at: at(workOffset, '18:00').toISOString(), ends_at: at(workOffset, '21:00').toISOString() });
    assert.ok(s3.shift.shift_id, 'ca đã hủy không chặn chồng giờ');
    const shiftRow = await one('SELECT created_by::text, updated_by::text, status_reason FROM hrmss.technician_shift WHERE shift_id = $1', [s2.shift.shift_id]);
    assert.deepEqual([shiftRow.created_by, shiftRow.updated_by, shiftRow.status_reason], [manager, manager, 'Đổi lịch học']);
    const listed = await shifts.listShifts({ from: day2, to: day2, technician_id: techA });
    assert.deepEqual(listed.items.map((s) => s.shift_id), [s1.shift.shift_id, s3.shift.shift_id], 'mặc định ẩn ca đã hủy, sắp theo giờ bắt đầu');
    assert.equal((await shifts.listShifts({ from: day2, to: day2, technician_id: techA, include_cancelled: 'true' })).items.length, 3);

    // ---------- Tái khám ----------
    const f = await makeRequest('F1', { preferred: at(0, '08:00'), tech: techA, start: at(0, '08:00'), end: at(0, '23:00') });
    const fStart = at(workOffset, '09:00'); const fEnd = at(workOffset, '11:00');
    await assert.rejects(followUps.scheduleFollowUp(manager, f.requestId, { scheduled_start: fStart.toISOString(), scheduled_end: fEnd.toISOString() }),
      (e) => code(e, 'FOLLOW_UP_NOT_REQUESTED'));
    await techJobs.requestFollowUp(techA, f.assignmentId, { reason: 'Chờ linh kiện', remaining_work: 'Thay bo mạch' });
    // Thợ C có việc khác trùng khung giờ tái khám -> TIME_CONFLICT thật từ dispatch SQL.
    await makeRequest('C1', { status: 'ASSIGNED', preferred: at(workOffset, '09:30'), visitStatus: 'SCHEDULED', tech: techC, start: at(workOffset, '09:30'), end: at(workOffset, '10:30') });
    await assert.rejects(followUps.scheduleFollowUp(manager, f.requestId, { scheduled_start: fStart.toISOString(), scheduled_end: fEnd.toISOString(), technician_id: techC }),
      (e) => code(e, 'TECHNICIAN_NOT_ELIGIBLE') && e.details.some((x) => x.message === 'TIME_CONFLICT'));
    // Lỗi -> rollback toàn bộ: lượt 1 vẫn đang sửa, chưa có lượt 2.
    assert.equal((await one('SELECT visit_status FROM hrmss.repair_visit WHERE visit_id = $1', [f.visitId])).visit_status, 'IN_PROGRESS');
    assert.equal((await all('SELECT 1 FROM hrmss.repair_visit WHERE request_id = $1', [f.requestId])).length, 1);

    const scheduled = await followUps.scheduleFollowUp(manager, f.requestId, { scheduled_start: fStart.toISOString(), scheduled_end: fEnd.toISOString() });
    assert.deepEqual([scheduled.visit.visit_number, scheduled.technician_id, scheduled.request_status], [2, Number(techA), 'IN_PROGRESS']);
    const visits = await all('SELECT visit_number::int, visit_status, remaining_work FROM hrmss.repair_visit WHERE request_id = $1 ORDER BY visit_number', [f.requestId]);
    assert.deepEqual(visits.map((v) => [v.visit_number, v.visit_status]), [[1, 'WORK_COMPLETED'], [2, 'SCHEDULED']]);
    assert.equal(visits[1].remaining_work, 'Thay bo mạch');
    const asg = await all(`SELECT a.assignment_id::text, a.assignment_status, v.visit_number::int FROM hrmss.technician_assignment a
      JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id WHERE v.request_id = $1 ORDER BY a.assignment_id`, [f.requestId]);
    assert.deepEqual(asg.map((a) => [a.assignment_status, a.visit_number]), [['ENDED', 1], ['ACTIVE', 2]]);
    const req = await one('SELECT request_status, preferred_time, preferred_time_end FROM hrmss.service_request WHERE request_id = $1', [f.requestId]);
    assert.deepEqual([req.request_status, req.preferred_time.toISOString(), req.preferred_time_end.toISOString()], ['IN_PROGRESS', fStart.toISOString(), fEnd.toISOString()]);
    // Thợ thấy việc mới (assignment_id mới) và lịch theo ngày có lượt tái khám.
    const newJob = await techJobs.getJob(techA, String(scheduled.assignment_id));
    assert.equal(newJob.job.visit.visit_number, 2);
    const mySchedule = await shifts.technicianSchedule(techA, { date: day2 });
    assert.ok(mySchedule.jobs.some((j) => j.assignment_id === scheduled.assignment_id), 'lịch thợ có lượt tái khám');
    assert.equal(mySchedule.shifts.length, 2);
    const teamSchedule = await shifts.officeSchedule({ date: day2 });
    const rowA = teamSchedule.technicians.find((t) => t.technician.technician_id === Number(techA));
    assert.ok(rowA && rowA.jobs.length >= 1 && rowA.shifts.length === 2);

    // Đổi giờ (giữ thợ) -> lịch sử; đổi thợ -> phân công cũ CANCELLED.
    const nStart = at(workOffset, '14:00'); const nEnd = at(workOffset, '16:00');
    const moved = await followUps.rescheduleFollowUp(manager, f.requestId, { scheduled_start: nStart.toISOString(), scheduled_end: nEnd.toISOString(), reason: 'Khách bận buổi sáng' });
    assert.deepEqual([moved.time_changed, moved.technician_changed], [true, false]);
    const changes = await all(`SELECT h.old_start, h.new_start, h.reason FROM hrmss.schedule_change_history h
      JOIN hrmss.repair_visit v ON v.visit_id = h.visit_id WHERE v.request_id = $1 ORDER BY h.change_id`, [f.requestId]);
    assert.equal(changes.length, 2);
    assert.deepEqual([changes[1].old_start.toISOString(), changes[1].new_start.toISOString(), changes[1].reason], [fStart.toISOString(), nStart.toISOString(), 'Khách bận buổi sáng']);
    // Thợ phải có ca chứa giờ bắt đầu mới được giao (luật NO_SHIFT): thợ B chưa có ca -> bị chặn, xếp ca rồi mới đổi được.
    await assert.rejects(followUps.rescheduleFollowUp(manager, f.requestId, { technician_id: techB, reason: 'Thợ B gần nhà khách' }),
      (e) => code(e, 'TECHNICIAN_NOT_ELIGIBLE') && e.details.some((x) => x.message === 'NO_SHIFT'));
    await shifts.createShift(manager, { technician_id: techB, starts_at: at(workOffset, '08:00').toISOString(), ends_at: at(workOffset, '17:00').toISOString() });
    const swapped = await followUps.rescheduleFollowUp(manager, f.requestId, { technician_id: techB, reason: 'Thợ B gần nhà khách' });
    assert.deepEqual([swapped.technician_changed, swapped.technician_id], [true, Number(techB)]);
    const asg2 = await all(`SELECT a.technician_id::text, a.assignment_status FROM hrmss.technician_assignment a
      JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id WHERE v.request_id = $1 AND v.visit_number = 2 ORDER BY a.assignment_id`, [f.requestId]);
    assert.deepEqual(asg2.map((a) => [a.technician_id, a.assignment_status]), [[techA, 'CANCELLED'], [techB, 'ACTIVE']]);

    // Thợ B trả việc lượt tái khám -> dispatch tự gán lại vào LƯỢT 2 (không phải lượt 1 đã xong).
    const bJob = await all(`SELECT a.assignment_id::text FROM hrmss.technician_assignment a JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
      WHERE v.request_id = $1 AND a.technician_id = $2 AND a.assignment_status = 'ACTIVE'`, [f.requestId, techB]);
    const released = await techJobs.releaseJob(techB, bJob[0].assignment_id, { reason: 'Xe hỏng' });
    assert.equal(released.release.reassigned, true, 'thợ A / C rảnh khung 14h-16h nên được tự gán');
    const active = await one(`SELECT a.technician_id::text, v.visit_number::int FROM hrmss.technician_assignment a
      JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id WHERE v.request_id = $1 AND a.assignment_status = 'ACTIVE'`, [f.requestId]);
    // Dispatch chấm điểm (ít việc hơn được ưu tiên) nên có thể là A hoặc C; không bao giờ là B (vừa trả việc).
    assert.ok([techA, techC].includes(active.technician_id), `thợ được gán: ${active.technician_id}`);
    assert.equal(active.visit_number, 2, 'gán vào lượt tái khám, không phải lượt 1 đã xong');
  } finally {
    await db.end();
  }
});
