import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Thời gian trong DB là UTC không múi giờ -> so với now() AT TIME ZONE 'UTC'.
// NOW: đoạn SQL "giờ hiện tại theo UTC", ghép vào các câu bên dưới cho khỏi lặp lại (hằng cố định, không phải dữ liệu người dùng).
const NOW = "(now() AT TIME ZONE 'UTC')";

// Truy vấn cho tác vụ định kỳ. Hàm "claim..." đánh dấu mốc đã báo bằng UPDATE ... WHERE mốc IS NULL
// nên chỉ một lượt (một instance) nhận được, không gửi cảnh báo trùng.
// context: transaction (khi gọi trong withTransaction) hoặc không có gì (đọc danh sách bên ngoài transaction).
export function createSchedulerRepository(context) {
  const { options, database } = ormContext(context);
  // Chạy SELECT raw SQL, trả mảng dòng.
  const select = (sql, replacements) => database.query(sql, { ...options, replacements, type: QueryTypes.SELECT });
  // Chạy UPDATE có gắn thêm RETURNING *; trả dòng đầu tiên hoặc null nếu không dòng nào khớp (đã bị lượt khác nhận).
  const update = async (sql, replacements) => {
    const [rows] = await database.query(`${sql} RETURNING *`, { ...options, replacements });
    return rows[0] ?? null;
  };

  return {
    // Đơn chưa có thợ đã quá giờ hẹn afterHours giờ và đã tạo ít nhất afterHours giờ -> tự hủy.
    overdueUnassigned({ afterHours, limit }) {
      return select(`SELECT request_id FROM hrmss.service_request
        WHERE request_status = 'RECEIVED' AND preferred_time IS NOT NULL
          AND GREATEST(preferred_time, created_at) <= ${NOW} - make_interval(hours => :afterHours)
        ORDER BY preferred_time LIMIT :limit`, { afterHours, limit });
    },

    // Đơn chưa có thợ, chưa báo văn phòng, đã chờ quá lâu hoặc sắp tới giờ hẹn.
    unassignedToAlert({ afterMin, beforeAppointmentMin, limit }) {
      return select(`SELECT request_id FROM hrmss.service_request
        WHERE request_status = 'RECEIVED' AND unassigned_alerted_at IS NULL
          AND (COALESCE(opened_to_technicians_at, created_at) <= ${NOW} - make_interval(mins => :afterMin)
               OR preferred_time <= ${NOW} + make_interval(mins => :beforeMin))
        ORDER BY request_id LIMIT :limit`, { afterMin, beforeMin: beforeAppointmentMin, limit });
    },

    // Đánh dấu đã báo văn phòng đơn chưa có thợ; null nếu đơn đã có thợ hoặc đã được báo.
    claimUnassignedAlert(requestId) {
      return update(`UPDATE hrmss.service_request SET unassigned_alerted_at = ${NOW}
        WHERE request_id = :requestId AND request_status = 'RECEIVED' AND unassigned_alerted_at IS NULL`, { requestId });
    },

    // Báo giá đang chờ khách (SENT), chưa nhắc, đã gửi quá afterMin phút, của đơn còn chờ quyết định.
    quotesToRemind({ afterMin, limit }) {
      return select(`SELECT q.quotation_id FROM hrmss.quotation q JOIN hrmss.service_request r ON r.request_id = q.request_id
        WHERE q.quotation_status = 'SENT' AND q.reminded_at IS NULL AND q.sent_at <= ${NOW} - make_interval(mins => :afterMin)
          AND r.request_status IN ('ASSIGNED', 'DIAGNOSED_PENDING_QUOTATION')
        ORDER BY q.quotation_id LIMIT :limit`, { afterMin, limit });
    },

    // Đánh dấu đã nhắc báo giá; null nếu báo giá không còn SENT hoặc đã được nhắc.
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

    // Báo giá còn ở trạng thái SENT; null nếu khách đã xử lý hoặc không tồn tại.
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

    // Đánh dấu đã cảnh báo thợ trễ; trả { technician_id, assignment_role, request_id, request_code } hoặc null nếu đã báo / thợ đã xuất phát.
    async claimLateAlert(assignmentId) {
      const row = await update(`UPDATE hrmss.technician_assignment SET late_alerted_at = ${NOW}
        WHERE assignment_id = :assignmentId AND assignment_status = 'ACTIVE' AND travel_started_at IS NULL
          AND late_alerted_at IS NULL`, { assignmentId });
      if (!row) return null;
      const [info] = await select(`SELECT r.request_id, r.request_code FROM hrmss.repair_visit v
        JOIN hrmss.service_request r ON r.request_id = v.request_id WHERE v.visit_id = :visitId`, { visitId: row.visit_id });
      return { technician_id: row.technician_id, assignment_role: row.assignment_role ?? 'LEAD', ...info };
    },

    // Người nhận cảnh báo văn phòng: tài khoản ACTIVE có quyền request.manage.
    officeStaffIds() {
      return select(`SELECT DISTINCT u.user_id FROM hrmss.user_account u
        JOIN hrmss.role_permission rp ON rp.role_id = u.role_id
        JOIN hrmss.permission p ON p.permission_id = rp.permission_id AND p.permission_code = 'request.manage'
        WHERE u.account_status = 'ACTIVE'`).then((rows) => rows.map((r) => r.user_id));
    },

    // Đơn sắp hết hạn bảo hành đúng mốc D-7, D-3, D-1 (giờ VN) chưa được gửi thông báo trong ngày hôm nay.
    // Chỉ đơn STANDARD đã xong / chờ nghiệm thu, khách có tài khoản app.
    // Mốc hết hạn = hết giai đoạn 2 (membership_support_end_date, theo warranty_days của dịch vụ); đơn không có
    // dịch vụ bảo hành (không có giai đoạn 2) thì lấy hết giai đoạn 1 (warranty_end_date). Cột trả về vẫn tên warranty_end_date;
    // membership_support = true khi mốc là hết giai đoạn 2 (để chọn nội dung thông báo).
    expiringWarranties({ daysList = [7, 3, 1], limit = 50 } = {}) {
      return select(`SELECT r.request_id, r.request_code, COALESCE(r.membership_support_end_date, r.warranty_end_date) AS warranty_end_date,
          (r.membership_support_end_date IS NOT NULL) AS membership_support,
          (COALESCE(r.membership_support_end_date, r.warranty_end_date) - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)::int AS days_left,
          c.user_id AS customer_user_id,
          (SELECT s.service_name_snapshot FROM hrmss.service_request_service s
            WHERE s.request_id = r.request_id ORDER BY s.request_service_id LIMIT 1) AS service_name
        FROM hrmss.service_request r
        JOIN hrmss.customer c ON c.customer_id = r.customer_id
        WHERE r.request_type = 'STANDARD'
          AND r.request_status IN ('COMPLETED', 'READY_FOR_ACCEPTANCE')
          AND r.warranty_end_date IS NOT NULL
          AND c.user_id IS NOT NULL
          AND (COALESCE(r.membership_support_end_date, r.warranty_end_date) - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) IN (:daysList)
          AND NOT EXISTS (
            SELECT 1 FROM hrmss.notification n
            WHERE n.recipient_id = c.user_id
              AND n.request_id = r.request_id
              AND n.notification_type = 'WARRANTY_EXPIRING_SOON'
              AND ((n.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
                  = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
          )
        ORDER BY 3, r.request_id
        LIMIT :limit`, { daysList, limit });
    },
  };
}
