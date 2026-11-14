import { QueryTypes, Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Mọi thợ ACTIVE kèm dữ liệu để xét điều kiện / chấm điểm cho 1 đơn.
// - specialty_ok: thợ đã được gán chuyên môn và mọi danh mục của đơn nằm trong chuyên môn của thợ
//   (thợ chưa gán chuyên môn nào -> không được bắn đơn).
// - time_conflict: thợ có việc ACTIVE khác trùng khung giờ hẹn (không có giờ kết thúc -> tính 2 giờ).
// - tọa độ thợ: vị trí GPS đang chia sẻ, chưa hết hạn phiên.
// Thời gian trong DB là UTC không múi giờ -> so với now() AT TIME ZONE 'UTC'.
const CANDIDATE_SQL = `
WITH req AS (
  SELECT r.request_id, r.preferred_time AS t_start,
         COALESCE(r.preferred_time_end, r.preferred_time + interval '2 hours') AS t_end,
         r.service_latitude AS lat, r.service_longitude AS lng, r.preferred_technician_code AS preferred_code
  FROM hrmss.service_request r WHERE r.request_id = :requestId
), req_cats AS (
  SELECT DISTINCT s.category_id FROM hrmss.service_request_service rs
  JOIN hrmss.service s ON s.service_id = rs.service_id WHERE rs.request_id = :requestId
)
SELECT u.user_id, u.employee_code, COALESCE(p.full_name, u.username) AS full_name,
       COALESCE(p.is_accepting_jobs, TRUE) AS accepting,
       (EXISTS (SELECT 1 FROM hrmss.technician_specialty ts WHERE ts.technician_id = u.user_id)
        AND NOT EXISTS (SELECT 1 FROM req_cats rc WHERE NOT EXISTS (
             SELECT 1 FROM hrmss.technician_specialty ts WHERE ts.technician_id = u.user_id AND ts.category_id = rc.category_id))) AS specialty_ok,
       (SELECT count(*) FROM hrmss.technician_assignment a
         WHERE a.technician_id = u.user_id AND a.assignment_status = 'ACTIVE')::int AS active_jobs,
       EXISTS (SELECT 1 FROM hrmss.technician_assignment a JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
         WHERE a.technician_id = u.user_id AND a.assignment_status = 'ACTIVE' AND v.request_id <> req.request_id
           AND req.t_start IS NOT NULL AND v.scheduled_start IS NOT NULL
           AND v.scheduled_start < req.t_end
           AND COALESCE(v.scheduled_end, v.scheduled_start + interval '2 hours') > req.t_start) AS time_conflict,
       EXISTS (SELECT 1 FROM hrmss.open_request_decline d
         WHERE d.request_id = req.request_id AND d.technician_id = u.user_id) AS declined,
       (SELECT avg(cr.rating) FROM hrmss.customer_review cr WHERE cr.technician_id = u.user_id) AS rating_avg,
       (SELECT max(a.assigned_at) FROM hrmss.technician_assignment a WHERE a.technician_id = u.user_id) AS last_assigned_at,
       (u.employee_code IS NOT NULL AND u.employee_code = req.preferred_code) AS preferred,
       req.lat AS request_lat, req.lng AS request_lng, l.latitude AS tech_lat, l.longitude AS tech_lng
FROM hrmss.user_account u
JOIN hrmss.role ro ON ro.role_id = u.role_id AND ro.role_code = 'TECHNICIAN'
LEFT JOIN hrmss.user_information p ON p.user_id = u.user_id
LEFT JOIN hrmss.user_location_state l ON l.user_id = u.user_id AND l.location_sharing_enabled AND l.latitude IS NOT NULL
  AND (l.location_session_expires_at IS NULL OR l.location_session_expires_at > (now() AT TIME ZONE 'UTC'))
CROSS JOIN req
WHERE u.account_status = 'ACTIVE' AND COALESCE(p.employment_status, 'active') = 'active'`;

// Truy vấn phân việc: ứng viên, khóa, tạo / kết thúc phân công, mở đơn cho thợ tự nhận.
export function createDispatchRepository(context) {
  const { models, options, database } = ormContext(context);
  const {
    service_request: Request, repair_visit: Visit, technician_assignment: Assignment, request_status_history: History,
  } = models;

  return {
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

    candidateRows(requestId) {
      return database.query(CANDIDATE_SQL, { ...options, replacements: { requestId }, type: QueryTypes.SELECT });
    },

    // Cùng khóa với thợ tự nhận (technician-jobs.repository.lockTechnicianForAccept): đếm số việc không bị vượt.
    async lockTechnician(technicianId) {
      if (!options.transaction) throw new TypeError('Transaction required for advisory lock');
      await database.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('hrmss:tech-accept:' || CAST(:technicianId AS TEXT), 0))",
        { ...options, replacements: { technicianId: String(technicianId) } },
      );
    },

    countActiveJobs(technicianId) {
      return Assignment.count({ ...options, where: { technician_id: technicianId, assignment_status: 'ACTIVE' } });
    },

    // Phân công ACTIVE của đơn (kèm trạng thái lần đến) — dùng khi văn phòng đổi thợ.
    async findActiveAssignment(requestId) {
      const row = await Assignment.findOne({
        ...options,
        attributes: ['assignment_id', 'technician_id', 'travel_started_at'],
        where: { assignment_status: 'ACTIVE' },
        include: [{ model: Visit, as: 'visit', attributes: ['visit_status'], required: true, where: { request_id: requestId } }],
        raw: true, nest: true,
      });
      return row ?? null;
    },

    async endAssignment(assignmentId, reason) {
      await Assignment.update(
        { assignment_status: 'CANCELLED', ended_at: new Date(), end_reason: reason },
        { ...options, where: { assignment_id: assignmentId, assignment_status: 'ACTIVE' } },
      );
    },

    // Tạo phân công ACTIVE cho đơn (dùng chung cho thợ tự nhận / hệ thống gán / văn phòng gán).
    // Khóa dòng đơn; đơn phải đang ở trạng thái `from` và chưa có phân công ACTIVE; requireOpen: đơn phải đã mở cho thợ tự nhận.
    // Trả assignment_id, hoặc null nếu đơn không còn hợp lệ (người khác vừa nhận).
    async createAssignment({ requestId, technicianId, assignedBy, source, note, changedBy, reason, from = 'RECEIVED', requireOpen = false }) {
      const request = await Request.findOne({ ...options, where: { request_id: requestId }, lock: Transaction.LOCK.UPDATE });
      if (!request || request.request_status !== from) return null;
      if (requireOpen && !request.opened_to_technicians_at) return null;
      let visit = await Visit.findOne({ ...options, where: { request_id: requestId }, order: [['visit_number', 'ASC']] });
      if (!visit) {
        visit = await Visit.create(
          { request_id: requestId, visit_number: 1, scheduled_start: request.preferred_time || new Date(), visit_status: 'SCHEDULED' },
          { ...options },
        );
      }
      if (await Assignment.findOne({ ...options, where: { visit_id: visit.visit_id, assignment_status: 'ACTIVE' } })) return null;
      const created = await Assignment.create({
        visit_id: visit.visit_id, technician_id: technicianId, assigned_by: assignedBy, assigned_at: new Date(),
        assignment_source: source, assignment_status: 'ACTIVE', notes: note,
      }, { ...options });
      if (from !== 'ASSIGNED') {
        await Request.update({ request_status: 'ASSIGNED' }, { ...options, where: { request_id: requestId } });
        await History.create(
          { request_id: requestId, changed_by: changedBy, previous_status: from, new_status: 'ASSIGNED', reason },
          { ...options },
        );
      }
      return created.assignment_id;
    },

    // Đơn đang ASSIGNED về lại RECEIVED (thợ cũ không còn làm được, ví dụ khách đổi giờ trùng lịch thợ).
    async reopen(requestId, { changedBy = null, reason }) {
      const [count] = await Request.update({ request_status: 'RECEIVED' }, { ...options, where: { request_id: requestId, request_status: 'ASSIGNED' } });
      if (count) {
        await History.create({ request_id: requestId, changed_by: changedBy, previous_status: 'ASSIGNED', new_status: 'RECEIVED', reason }, { ...options });
      }
      return count > 0;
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
