import { QueryTypes, Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Mọi thợ ACTIVE kèm dữ liệu để xét điều kiện / chấm điểm cho 1 đơn.
// - specialty_ok: thợ đã được gán chuyên môn và mọi danh mục của đơn nằm trong chuyên môn của thợ
//   (thợ chưa gán chuyên môn nào -> không được bắn đơn).
// - time_conflict: thợ có việc ACTIVE khác trùng khung giờ hẹn (không có giờ kết thúc -> tính 2 giờ).
// - tọa độ thợ: vị trí GPS đang chia sẻ, chưa hết hạn phiên.
// Thời gian trong DB là UTC không múi giờ -> so với now() AT TIME ZONE 'UTC'.
const CANDIDATE_SQL = `
WITH
-- Đơn đang xét: khung giờ hẹn (thiếu giờ kết thúc -> +2 giờ), tọa độ nhà khách, mã thợ khách chỉ định.
req AS (
  SELECT r.request_id, r.preferred_time AS t_start,
         COALESCE(r.preferred_time_end, r.preferred_time + interval '2 hours') AS t_end,
         r.service_latitude AS lat, r.service_longitude AS lng, r.preferred_technician_code AS preferred_code
  FROM hrmss.service_request r
  WHERE r.request_id = :requestId
),
-- Các danh mục dịch vụ có trong đơn.
req_cats AS (
  SELECT DISTINCT s.category_id
  FROM hrmss.service_request_service rs
  JOIN hrmss.service s ON s.service_id = rs.service_id
  WHERE rs.request_id = :requestId
),
-- Thợ đang làm việc: tài khoản ACTIVE, role TECHNICIAN, chưa nghỉ việc.
techs AS (
  SELECT u.user_id, u.employee_code, COALESCE(p.full_name, u.username) AS full_name,
         COALESCE(p.is_accepting_jobs, TRUE) AS accepting
  FROM hrmss.user_account u
  JOIN hrmss.role ro ON ro.role_id = u.role_id AND ro.role_code = 'TECHNICIAN'
  LEFT JOIN hrmss.user_information p ON p.user_id = u.user_id
  WHERE u.account_status = 'ACTIVE' AND COALESCE(p.employment_status, 'active') = 'active'
),
-- Mỗi thợ có chuyên môn: số danh mục của đơn mà thợ phủ được.
specialty AS (
  SELECT ts.technician_id,
         count(DISTINCT ts.category_id) FILTER (WHERE ts.category_id IN (SELECT category_id FROM req_cats)) AS covered,
         array_agg(DISTINCT ts.category_id) FILTER (WHERE ts.category_id IN (SELECT category_id FROM req_cats)) AS covered_ids
  FROM hrmss.technician_specialty ts
  GROUP BY ts.technician_id
),
-- Số việc ACTIVE và lần được giao việc gần nhất (mọi trạng thái).
assign_stats AS (
  SELECT a.technician_id,
         count(*) FILTER (WHERE a.assignment_status = 'ACTIVE')::int AS active_jobs,
         max(a.assigned_at) AS last_assigned_at
  FROM hrmss.technician_assignment a
  GROUP BY a.technician_id
),
-- Thợ có việc ACTIVE khác chồng lên khung giờ hẹn của đơn.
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
-- Thợ có ca AVAILABLE chứa giờ bắt đầu hẹn của đơn (thợ không có ca thì không được bắn / nhận đơn).
on_shift AS (
  SELECT DISTINCT s.technician_id
  FROM hrmss.technician_shift s
  CROSS JOIN req
  WHERE s.shift_status = 'AVAILABLE' AND req.t_start IS NOT NULL
    AND s.starts_at <= req.t_start AND s.ends_at > req.t_start
),
-- Thợ đã từ chối / trả đơn này.
declines AS (
  SELECT DISTINCT d.technician_id
  FROM hrmss.open_request_decline d
  WHERE d.request_id = :requestId
),
-- Số sao trung bình của thợ.
ratings AS (
  SELECT cr.technician_id, avg(cr.rating) AS rating_avg
  FROM hrmss.customer_review cr
  GROUP BY cr.technician_id
)
SELECT t.user_id, t.employee_code, t.full_name, t.accepting,
       -- Có chuyên môn và phủ đủ mọi danh mục của đơn.
       (sp.technician_id IS NOT NULL AND sp.covered = (SELECT count(*) FROM req_cats)) AS specialty_ok,
       -- Danh mục của đơn thợ phủ được + mọi danh mục của đơn (để ghép đội thợ chính + thợ phụ).
       COALESCE(sp.covered_ids, '{}') AS covered_category_ids,
       COALESCE((SELECT array_agg(category_id) FROM req_cats), '{}') AS request_category_ids,
       COALESCE(st.active_jobs, 0) AS active_jobs,
       (b.technician_id IS NOT NULL) AS time_conflict,
       (dc.technician_id IS NOT NULL) AS declined,
       -- Đơn chưa có giờ hẹn thì không xét ca.
       (sh.technician_id IS NOT NULL OR req.t_start IS NULL) AS on_shift,
       rt.rating_avg,
       st.last_assigned_at,
       (t.employee_code IS NOT NULL AND t.employee_code = req.preferred_code) AS preferred,
       req.lat AS request_lat, req.lng AS request_lng, l.latitude AS tech_lat, l.longitude AS tech_lng,
       -- Tuổi vị trí (giây) để policy giảm dần độ tin cậy; các mốc thời gian lưu theo UTC.
       EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'UTC') - l.location_recorded_at)) AS tech_location_age_s
FROM techs t
CROSS JOIN req
LEFT JOIN specialty sp    ON sp.technician_id = t.user_id
LEFT JOIN assign_stats st ON st.technician_id = t.user_id
LEFT JOIN busy b          ON b.technician_id = t.user_id
LEFT JOIN declines dc     ON dc.technician_id = t.user_id
LEFT JOIN on_shift sh     ON sh.technician_id = t.user_id
LEFT JOIN ratings rt      ON rt.technician_id = t.user_id
LEFT JOIN hrmss.user_location_state l ON l.user_id = t.user_id AND l.location_sharing_enabled AND l.latitude IS NOT NULL
  AND l.location_recorded_at IS NOT NULL
  AND (l.location_session_expires_at IS NULL OR l.location_session_expires_at > (now() AT TIME ZONE 'UTC'))`;

// Truy vấn phân việc: ứng viên, khóa, tạo / kết thúc phân công, mở đơn cho thợ tự nhận.
export function createDispatchRepository(context) {
  const { models, options, database } = ormContext(context);
  const {
    service_request: Request, repair_visit: Visit, technician_assignment: Assignment, request_status_history: History,
  } = models;

  return {
    // Thông tin đơn cho phân việc; forUpdate = true thì khóa dòng (bắt buộc có transaction, không có thì ném TypeError).
    findRequest(requestId, { forUpdate = false } = {}) {
      if (forUpdate && !options.transaction) throw new TypeError('Transaction required for row lock');
      return Request.findOne({
        ...options,
        attributes: ['request_id', 'request_code', 'request_status', 'preferred_time', 'opened_to_technicians_at'],
        where: { request_id: requestId },
        ...(forUpdate ? { lock: Transaction.LOCK.UPDATE } : {}),
        raw: true,
      });
    },

    // Chạy CANDIDATE_SQL: mỗi thợ ACTIVE một dòng dữ liệu thô (chưa chấm điểm).
    candidateRows(requestId) {
      return database.query(CANDIDATE_SQL, { ...options, replacements: { requestId }, type: QueryTypes.SELECT });
    },

    // Cùng khóa với thợ tự nhận (technician-jobs.repository.lockTechnicianForAccept): đếm số việc không bị vượt.
    // Lưu ý: khóa advisory theo transaction, tự nhả khi commit / rollback; không có transaction thì ném TypeError.
    async lockTechnician(technicianId) {
      if (!options.transaction) throw new TypeError('Transaction required for advisory lock');
      await database.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('hrmss:tech-accept:' || CAST(:technicianId AS TEXT), 0))",
        { ...options, replacements: { technicianId: String(technicianId) } },
      );
    },

    // Số phân công ACTIVE của thợ (mọi đơn).
    countActiveJobs(technicianId) {
      return Assignment.count({ ...options, where: { technician_id: technicianId, assignment_status: 'ACTIVE' } });
    },

    // Phân công ACTIVE của thợ CHÍNH của đơn (kèm trạng thái lần đến) — dùng khi văn phòng đổi thợ.
    async findActiveAssignment(requestId) {
      const row = await Assignment.findOne({
        ...options,
        attributes: ['assignment_id', 'technician_id', 'travel_started_at'],
        where: { assignment_status: 'ACTIVE', assignment_role: 'LEAD' },
        include: [{ model: Visit, as: 'visit', attributes: ['visit_status'], required: true, where: { request_id: requestId } }],
        raw: true, nest: true,
      });
      return row ?? null;
    },

    // Cả đội đang làm đơn (mọi phân công ACTIVE, thợ chính và thợ phụ), cũ trước.
    findActiveTeam(requestId) {
      return Assignment.findAll({
        ...options,
        attributes: ['assignment_id', 'technician_id', 'assignment_role', 'support_category_ids', 'travel_started_at'],
        where: { assignment_status: 'ACTIVE' },
        include: [{ model: Visit, as: 'visit', attributes: ['visit_id', 'visit_status'], required: true, where: { request_id: requestId } }],
        order: [['assignment_id', 'ASC']],
        raw: true, nest: true,
      });
    },

    // Thêm thợ phụ vào lượt đến mới nhất của đơn, phụ trách categoryIds. Không đổi trạng thái đơn.
    // Trả assignment_id, hoặc null nếu lượt đến chưa có thợ chính ACTIVE / thợ này đã trong đội.
    async addSupport({ requestId, technicianId, assignedBy, source, note, categoryIds }) {
      const visit = await Visit.findOne({ ...options, where: { request_id: requestId }, order: [['visit_number', 'DESC']], raw: true });
      if (!visit) return null;
      const team = await Assignment.findAll({
        ...options, attributes: ['technician_id', 'assignment_role'], where: { visit_id: visit.visit_id, assignment_status: 'ACTIVE' }, raw: true,
      });
      if (!team.some((a) => a.assignment_role === 'LEAD')) return null;
      if (team.some((a) => String(a.technician_id) === String(technicianId))) return null;
      const created = await Assignment.create({
        visit_id: visit.visit_id, technician_id: technicianId, assigned_by: assignedBy, assigned_at: new Date(),
        assignment_source: source, assignment_status: 'ACTIVE', notes: note,
        assignment_role: 'SUPPORT', support_category_ids: categoryIds.map(String),
      }, { ...options });
      return created.assignment_id;
    },

    // Hủy một phân công còn ACTIVE (đặt CANCELLED + lý do); phân công không còn ACTIVE thì bỏ qua.
    async endAssignment(assignmentId, reason) {
      await Assignment.update(
        { assignment_status: 'CANCELLED', ended_at: new Date(), end_reason: reason },
        { ...options, where: { assignment_id: assignmentId, assignment_status: 'ACTIVE' } },
      );
    },

    // Tạo phân công ACTIVE của thợ CHÍNH cho đơn (dùng chung cho thợ tự nhận / hệ thống gán / văn phòng gán).
    // Khóa dòng đơn; đơn phải đang ở trạng thái `from`, lượt đến chưa có thợ chính ACTIVE và thợ này chưa trong đội;
    // requireOpen: đơn phải đã mở cho thợ tự nhận. Thợ phụ thêm bằng addSupport.
    // Trả assignment_id, hoặc null nếu đơn không còn hợp lệ (người khác vừa nhận).
    // Lưu ý: from = 'ASSIGNED' (đổi thợ) thì không đổi trạng thái đơn, không ghi lịch sử; đơn chưa có lượt đến thì tạo lượt 1.
    // officeNote: lý do nội bộ của văn phòng (cột office_note, chỉ văn phòng xem qua listAssignments); không có thì bỏ qua.
    async createAssignment({ requestId, technicianId, assignedBy, source, note, changedBy, reason, officeNote = null, from = 'RECEIVED', requireOpen = false }) {
      const request = await Request.findOne({ ...options, where: { request_id: requestId }, lock: Transaction.LOCK.UPDATE });
      if (!request || request.request_status !== from) return null;
      if (requireOpen && !request.opened_to_technicians_at) return null;
      // Lượt đến mới nhất (đơn có lượt tái khám: gán vào lượt tái khám, không gán vào lượt 1 đã xong).
      let visit = await Visit.findOne({ ...options, where: { request_id: requestId }, order: [['visit_number', 'DESC']] });
      if (!visit) {
        visit = await Visit.create(
          { request_id: requestId, visit_number: 1, scheduled_start: request.preferred_time || new Date(), visit_status: 'SCHEDULED' },
          { ...options },
        );
      }
      const open = await Assignment.findAll({
        ...options, attributes: ['technician_id', 'assignment_role'], where: { visit_id: visit.visit_id, assignment_status: 'ACTIVE' }, raw: true,
      });
      if (open.some((a) => a.assignment_role === 'LEAD' || String(a.technician_id) === String(technicianId))) return null;
      const created = await Assignment.create({
        visit_id: visit.visit_id, technician_id: technicianId, assigned_by: assignedBy, assigned_at: new Date(),
        assignment_source: source, assignment_status: 'ACTIVE', notes: note, assignment_role: 'LEAD',
      }, { ...options });
      // Cột office_note không khai trong model Sequelize: các truy vấn đọc phân công khác không tự SELECT cột này
      // (DB chưa chạy phần schema mới vẫn chạy được); chỉ ghi khi văn phòng có nhập lý do.
      if (officeNote) {
        await database.query(
          'UPDATE hrmss.technician_assignment SET office_note = :officeNote WHERE assignment_id = :assignmentId',
          { ...options, replacements: { officeNote, assignmentId: created.assignment_id } },
        );
      }
      if (from !== 'ASSIGNED') {
        await Request.update({ request_status: 'ASSIGNED' }, { ...options, where: { request_id: requestId } });
        await History.create(
          { request_id: requestId, changed_by: changedBy, previous_status: from, new_status: 'ASSIGNED', reason },
          { ...options },
        );
      }
      return created.assignment_id;
    },

    // Lịch sử phân công của đơn (mọi lượt đến, mọi trạng thái) cho văn phòng, cũ trước (assigned_at rồi assignment_id).
    // Gồm cả office_note (lý do nội bộ của văn phòng) — không dùng truy vấn này cho màn hình khách / thợ.
    listAssignments(requestId) {
      return database.query(`
        SELECT a.assignment_id, a.visit_id, v.visit_number, a.technician_id,
               COALESCE(ti.full_name, tu.username) AS technician_name, tu.employee_code,
               a.assignment_role, a.assignment_status, a.assignment_source,
               a.assigned_by AS assigned_by_id, COALESCE(bi.full_name, bu.username) AS assigned_by_name,
               a.assigned_at, a.ended_at, a.end_reason, a.office_note
        FROM hrmss.technician_assignment a
        JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
        LEFT JOIN hrmss.user_account tu ON tu.user_id = a.technician_id
        LEFT JOIN hrmss.user_information ti ON ti.user_id = a.technician_id
        LEFT JOIN hrmss.user_account bu ON bu.user_id = a.assigned_by
        LEFT JOIN hrmss.user_information bi ON bi.user_id = a.assigned_by
        WHERE v.request_id = :requestId
        ORDER BY a.assigned_at ASC NULLS LAST, a.assignment_id ASC`,
      { ...options, replacements: { requestId }, type: QueryTypes.SELECT });
    },

    // Đơn đang ASSIGNED về lại RECEIVED (thợ cũ không còn làm được, ví dụ khách đổi giờ trùng lịch thợ).
    // Trả true nếu đã đổi; đơn không ở ASSIGNED thì không làm gì và trả false.
    async reopen(requestId, { changedBy = null, reason }) {
      const [count] = await Request.update({ request_status: 'RECEIVED' }, { ...options, where: { request_id: requestId, request_status: 'ASSIGNED' } });
      if (count) {
        await History.create({ request_id: requestId, changed_by: changedBy, previous_status: 'ASSIGNED', new_status: 'RECEIVED', reason }, { ...options });
      }
      return count > 0;
    },

    // Người điều phối (role có request.manage, tài khoản ACTIVE): nhận báo "đơn chờ phân công" khi tắt tự động bắn đơn.
    async dispatcherIds() {
      const rows = await database.query(`SELECT DISTINCT u.user_id FROM hrmss.user_account u
        JOIN hrmss.role_permission rp ON rp.role_id = u.role_id
        JOIN hrmss.permission p ON p.permission_id = rp.permission_id AND p.permission_code = 'request.manage'
        WHERE u.account_status = 'ACTIVE'`, { ...options, type: QueryTypes.SELECT });
      return rows.map((r) => r.user_id);
    },

    // Mở đơn cho thợ tự nhận (giữ thời điểm mở đầu tiên).
    async openToMarket(requestId) {
      await Request.update(
        { opened_to_technicians_at: new Date() },
        { ...options, where: { request_id: requestId, opened_to_technicians_at: null } },
      );
    },
  };
}
