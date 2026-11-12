import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Thời gian trong DB là UTC không múi giờ -> so với now() AT TIME ZONE 'UTC'.
const NOW = "(now() AT TIME ZONE 'UTC')";

// Truy vấn cho tác vụ định kỳ. Hàm "claim..." đánh dấu mốc đã báo bằng UPDATE ... WHERE mốc IS NULL
// nên chỉ một lượt (một instance) nhận được, không gửi cảnh báo trùng.
export function createSchedulerRepository(context) {
  const { options, database } = ormContext(context);
  const select = (sql, replacements) => database.query(sql, { ...options, replacements, type: QueryTypes.SELECT });
  const update = async (sql, replacements) => {
    const [rows] = await database.query(`${sql} RETURNING *`, { ...options, replacements });
    return rows[0] ?? null;
  };

  return {
    // Đơn chưa có thợ đã quá giờ hẹn -> tự hủy.
    overdueUnassigned(limit) {
      return select(`SELECT request_id FROM hrmss.service_request
        WHERE request_status = 'RECEIVED' AND preferred_time IS NOT NULL AND preferred_time <= ${NOW}
        ORDER BY preferred_time LIMIT :limit`, { limit });
    },

    // Đơn chưa có thợ, chưa báo văn phòng, đã chờ quá lâu hoặc sắp tới giờ hẹn.
    unassignedToAlert({ afterMin, beforeAppointmentMin, limit }) {
      return select(`SELECT request_id FROM hrmss.service_request
        WHERE request_status = 'RECEIVED' AND unassigned_alerted_at IS NULL
          AND (COALESCE(opened_to_technicians_at, created_at) <= ${NOW} - make_interval(mins => :afterMin)
               OR preferred_time <= ${NOW} + make_interval(mins => :beforeMin))
        ORDER BY request_id LIMIT :limit`, { afterMin, beforeMin: beforeAppointmentMin, limit });
    },

    claimUnassignedAlert(requestId) {
      return update(`UPDATE hrmss.service_request SET unassigned_alerted_at = ${NOW}
        WHERE request_id = :requestId AND request_status = 'RECEIVED' AND unassigned_alerted_at IS NULL`, { requestId });
    },

    // Báo giá đang chờ khách (SENT) của đơn còn chờ quyết định.
    quotesToRemind({ afterMin, limit }) {
      return select(`SELECT q.quotation_id FROM hrmss.quotation q JOIN hrmss.service_request r ON r.request_id = q.request_id
        WHERE q.quotation_status = 'SENT' AND q.reminded_at IS NULL AND q.sent_at <= ${NOW} - make_interval(mins => :afterMin)
          AND r.request_status IN ('ASSIGNED', 'DIAGNOSED_PENDING_QUOTATION')
        ORDER BY q.quotation_id LIMIT :limit`, { afterMin, limit });
    },

    claimQuoteReminder(quotationId) {
      return update(`UPDATE hrmss.quotation SET reminded_at = ${NOW}
        WHERE quotation_id = :quotationId AND quotation_status = 'SENT' AND reminded_at IS NULL`, { quotationId });
    },

    // Báo giá quá hạn: gửi quá N giờ, hoặc báo giá trước khi thợ đi (đơn ASSIGNED) mà đã tới giờ hẹn.
    quotesToExpire({ afterHours, limit }) {
      return select(`SELECT q.quotation_id, q.request_id FROM hrmss.quotation q JOIN hrmss.service_request r ON r.request_id = q.request_id
        WHERE q.quotation_status = 'SENT' AND r.request_status IN ('ASSIGNED', 'DIAGNOSED_PENDING_QUOTATION')
          AND (q.sent_at <= ${NOW} - make_interval(hours => :afterHours)
               OR (r.request_status = 'ASSIGNED' AND r.preferred_time <= ${NOW}))
        ORDER BY q.quotation_id LIMIT :limit`, { afterHours, limit });
    },

    findSentQuotation(quotationId) {
      return select(`SELECT quotation_id, request_id FROM hrmss.quotation WHERE quotation_id = :quotationId AND quotation_status = 'SENT'`,
        { quotationId }).then((rows) => rows[0] ?? null);
    },

    // Đã tới giờ hẹn mà thợ chưa xuất phát (phân công ACTIVE, lượt đến còn SCHEDULED).
    lateDepartures({ afterMin, limit }) {
      return select(`SELECT a.assignment_id FROM hrmss.technician_assignment a
        JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
        JOIN hrmss.service_request r ON r.request_id = v.request_id
        WHERE a.assignment_status = 'ACTIVE' AND a.travel_started_at IS NULL AND a.late_alerted_at IS NULL
          AND v.visit_status = 'SCHEDULED' AND r.request_status = 'ASSIGNED'
          AND r.preferred_time <= ${NOW} - make_interval(mins => :afterMin)
        ORDER BY a.assignment_id LIMIT :limit`, { afterMin, limit });
    },

    async claimLateAlert(assignmentId) {
      const row = await update(`UPDATE hrmss.technician_assignment SET late_alerted_at = ${NOW}
        WHERE assignment_id = :assignmentId AND assignment_status = 'ACTIVE' AND travel_started_at IS NULL
          AND late_alerted_at IS NULL`, { assignmentId });
      if (!row) return null;
      const [info] = await select(`SELECT r.request_id, r.request_code FROM hrmss.repair_visit v
        JOIN hrmss.service_request r ON r.request_id = v.request_id WHERE v.visit_id = :visitId`, { visitId: row.visit_id });
      return { technician_id: row.technician_id, ...info };
    },

    // Người nhận cảnh báo văn phòng: tài khoản ACTIVE có quyền request.manage.
    officeStaffIds() {
      return select(`SELECT DISTINCT u.user_id FROM hrmss.user_account u
        JOIN hrmss.role_permission rp ON rp.role_id = u.role_id
        JOIN hrmss.permission p ON p.permission_id = rp.permission_id AND p.permission_code = 'request.manage'
        WHERE u.account_status = 'ACTIVE'`).then((rows) => rows.map((r) => r.user_id));
    },
  };
}
