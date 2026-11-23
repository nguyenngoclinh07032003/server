// QueryTypes: báo cho Sequelize biết câu SQL là SELECT để nó trả thẳng mảng dòng.
import { QueryTypes } from 'sequelize';
// ormContext: lấy kết nối DB và transaction hiện tại để mọi câu SQL chạy đúng transaction.
import { ormContext } from '../../db/orm-context.js';

// Thời gian trong DB là UTC không múi giờ -> so với now() AT TIME ZONE 'UTC'.
// NOW: đoạn SQL "giờ hiện tại theo UTC", ghép vào các câu bên dưới cho khỏi lặp lại (hằng cố định, không phải dữ liệu người dùng).
const NOW = "(now() AT TIME ZONE 'UTC')";

// Truy vấn cho tác vụ định kỳ. Hàm "claim..." đánh dấu mốc đã báo bằng UPDATE ... WHERE mốc IS NULL
// nên chỉ một lượt (một instance) nhận được, không gửi cảnh báo trùng.
// context: transaction (khi gọi trong withTransaction) hoặc không có gì (đọc danh sách bên ngoài transaction).
export function createSchedulerRepository(context) {
  // options: chứa transaction; database: kết nối Sequelize để chạy SQL thô.
  const { options, database } = ormContext(context);
  // select: chạy câu SELECT với tham số đặt tên (:tên) -> trả mảng dòng. Tham số truyền riêng nên chống SQL Injection.
  const select = (sql, replacements) => database.query(sql, { ...options, replacements, type: QueryTypes.SELECT });
  // update: chạy câu UPDATE kèm RETURNING * để lấy lại dòng vừa sửa.
  const update = async (sql, replacements) => {
    // rows: các dòng bị UPDATE (Postgres trả về nhờ RETURNING *).
    const [rows] = await database.query(`${sql} RETURNING *`, { ...options, replacements });
    // Trả dòng đầu tiên; không dòng nào khớp điều kiện (đã có người claim trước) -> null.
    return rows[0] ?? null;
  };

  // Trả object gom các hàm truy vấn để scheduler.service gọi.
  return {
    // Đơn chưa có thợ đã quá giờ hẹn -> tự hủy.
    overdueUnassigned(limit) {
      // RECEIVED = đơn đã nhận nhưng chưa có thợ; preferred_time = giờ hẹn khách chọn. Lấy tối đa :limit đơn, đơn hẹn sớm nhất trước.
      return select(`SELECT request_id FROM hrmss.service_request
        WHERE request_status = 'RECEIVED' AND preferred_time IS NOT NULL AND preferred_time <= ${NOW}
        ORDER BY preferred_time LIMIT :limit`, { limit });
    },

    // Đơn chưa có thợ, chưa báo văn phòng, đã chờ quá lâu hoặc sắp tới giờ hẹn.
    unassignedToAlert({ afterMin, beforeAppointmentMin, limit }) {
      // unassigned_alerted_at IS NULL = chưa báo lần nào. Mốc chờ tính từ lúc mở cho thợ tự nhận, chưa mở thì từ lúc tạo đơn.
      // make_interval(mins => n) = khoảng thời gian n phút.
      return select(`SELECT request_id FROM hrmss.service_request
        WHERE request_status = 'RECEIVED' AND unassigned_alerted_at IS NULL
          AND (COALESCE(opened_to_technicians_at, created_at) <= ${NOW} - make_interval(mins => :afterMin)
               OR preferred_time <= ${NOW} + make_interval(mins => :beforeMin))
        ORDER BY request_id LIMIT :limit`, { afterMin, beforeMin: beforeAppointmentMin, limit });
    },

    // "Giành" quyền báo văn phòng cho một đơn: ghi giờ đã báo, chỉ thành công nếu đơn vẫn RECEIVED và chưa ai báo.
    claimUnassignedAlert(requestId) {
      // Trả dòng đơn vừa đánh dấu (có request_code để ghi vào thông báo), hoặc null nếu đã báo rồi / đơn đã có thợ.
      return update(`UPDATE hrmss.service_request SET unassigned_alerted_at = ${NOW}
        WHERE request_id = :requestId AND request_status = 'RECEIVED' AND unassigned_alerted_at IS NULL`, { requestId });
    },

    // Báo giá đang chờ khách (SENT) của đơn còn chờ quyết định.
    quotesToRemind({ afterMin, limit }) {
      // Báo giá đã gửi quá afterMin phút, chưa nhắc lần nào (reminded_at IS NULL), đơn đang ở bước chờ khách duyệt.
      return select(`SELECT q.quotation_id FROM hrmss.quotation q JOIN hrmss.service_request r ON r.request_id = q.request_id
        WHERE q.quotation_status = 'SENT' AND q.reminded_at IS NULL AND q.sent_at <= ${NOW} - make_interval(mins => :afterMin)
          AND r.request_status IN ('ASSIGNED', 'DIAGNOSED_PENDING_QUOTATION')
        ORDER BY q.quotation_id LIMIT :limit`, { afterMin, limit });
    },

    // "Giành" quyền nhắc khách cho một báo giá: ghi giờ đã nhắc nếu báo giá vẫn SENT và chưa nhắc.
    claimQuoteReminder(quotationId) {
      // Trả dòng báo giá (có request_id để gửi thông báo cho khách của đơn), hoặc null nếu đã nhắc / khách đã trả lời.
      return update(`UPDATE hrmss.quotation SET reminded_at = ${NOW}
        WHERE quotation_id = :quotationId AND quotation_status = 'SENT' AND reminded_at IS NULL`, { quotationId });
    },

    // Báo giá quá hạn: gửi quá N giờ, hoặc báo giá trước khi thợ đi (đơn ASSIGNED) mà đã tới giờ hẹn.
    quotesToExpire({ afterHours, limit }) {
      // Lấy cả quotation_id và request_id: service cần request_id để hủy đơn, quotation_id để kiểm tra lại báo giá.
      return select(`SELECT q.quotation_id, q.request_id FROM hrmss.quotation q JOIN hrmss.service_request r ON r.request_id = q.request_id
        WHERE q.quotation_status = 'SENT' AND r.request_status IN ('ASSIGNED', 'DIAGNOSED_PENDING_QUOTATION')
          AND (q.sent_at <= ${NOW} - make_interval(hours => :afterHours)
               OR (r.request_status = 'ASSIGNED' AND r.preferred_time <= ${NOW}))
        ORDER BY q.quotation_id LIMIT :limit`, { afterHours, limit });
    },

    // Đọc lại một báo giá nếu nó VẪN đang chờ khách (SENT); dùng làm "chốt chặn" trước khi tự hủy đơn.
    findSentQuotation(quotationId) {
      // Có dòng -> trả dòng đầu; không có (khách vừa duyệt / từ chối) -> null.
      return select(`SELECT quotation_id, request_id FROM hrmss.quotation WHERE quotation_id = :quotationId AND quotation_status = 'SENT'`,
        { quotationId }).then((rows) => rows[0] ?? null);
    },

    // Đã tới giờ hẹn mà thợ chưa xuất phát (phân công ACTIVE, lượt đến còn SCHEDULED).
    lateDepartures({ afterMin, limit }) {
      // Nối phân công -> lượt đến (repair_visit) -> đơn; travel_started_at IS NULL = thợ chưa bấm "Xuất phát",
      // late_alerted_at IS NULL = chưa cảnh báo lần nào.
      return select(`SELECT a.assignment_id FROM hrmss.technician_assignment a
        JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
        JOIN hrmss.service_request r ON r.request_id = v.request_id
        WHERE a.assignment_status = 'ACTIVE' AND a.travel_started_at IS NULL AND a.late_alerted_at IS NULL
          AND v.visit_status = 'SCHEDULED' AND r.request_status = 'ASSIGNED'
          AND r.preferred_time <= ${NOW} - make_interval(mins => :afterMin)
        ORDER BY a.assignment_id LIMIT :limit`, { afterMin, limit });
    },

    // "Giành" quyền cảnh báo thợ trễ cho một phân công, rồi lấy thêm mã đơn để ghi vào thông báo.
    async claimLateAlert(assignmentId) {
      // row: dòng phân công vừa được đánh dấu late_alerted_at (null nếu thợ đã xuất phát hoặc đã cảnh báo rồi).
      const row = await update(`UPDATE hrmss.technician_assignment SET late_alerted_at = ${NOW}
        WHERE assignment_id = :assignmentId AND assignment_status = 'ACTIVE' AND travel_started_at IS NULL
          AND late_alerted_at IS NULL`, { assignmentId });
      // Không giành được -> null để service bỏ qua, không gửi trùng.
      if (!row) return null;
      // info: request_id + request_code của đơn chứa lượt đến này (để gửi thông báo cho đúng đơn).
      const [info] = await select(`SELECT r.request_id, r.request_code FROM hrmss.repair_visit v
        JOIN hrmss.service_request r ON r.request_id = v.request_id WHERE v.visit_id = :visitId`, { visitId: row.visit_id });
      // Trả id thợ (để nhắc thợ) cùng thông tin đơn.
      return { technician_id: row.technician_id, ...info };
    },

    // Người nhận cảnh báo văn phòng: tài khoản ACTIVE có quyền request.manage.
    officeStaffIds() {
      // Nối tài khoản -> quyền của vai trò -> lọc mã 'request.manage'; DISTINCT để mỗi người chỉ một lần. Trả mảng user_id.
      return select(`SELECT DISTINCT u.user_id FROM hrmss.user_account u
        JOIN hrmss.role_permission rp ON rp.role_id = u.role_id
        JOIN hrmss.permission p ON p.permission_id = rp.permission_id AND p.permission_code = 'request.manage'
        WHERE u.account_status = 'ACTIVE'`).then((rows) => rows.map((r) => r.user_id));
    },

    // Đơn sắp hết hạn bảo hành đúng mốc D-7, D-3, D-1 (giờ VN) chưa được gửi thông báo trong ngày hôm nay.
    // daysList: các mốc số ngày còn lại; limit: số đơn tối đa mỗi lượt (mặc định 50).
    expiringWarranties({ daysList = [7, 3, 1], limit = 50 } = {}) {
      // Chỉ đơn thường (STANDARD) đã xong / chờ nghiệm thu, có ngày hết bảo hành và khách có tài khoản app.
      // days_left = ngày hết bảo hành − hôm nay (giờ VN); service_name = tên dịch vụ đầu tiên của đơn để ghi vào lời nhắc.
      // NOT EXISTS: hôm nay đã có thông báo WARRANTY_EXPIRING_SOON cho đơn này thì bỏ qua (không nhắc 2 lần/ngày).
      return select(`SELECT r.request_id, r.request_code, r.warranty_end_date,
          (r.warranty_end_date - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)::int AS days_left,
          c.user_id AS customer_user_id,
          (SELECT s.service_name_snapshot FROM hrmss.service_request_service s
            WHERE s.request_id = r.request_id ORDER BY s.request_service_id LIMIT 1) AS service_name
        FROM hrmss.service_request r
        JOIN hrmss.customer c ON c.customer_id = r.customer_id
        WHERE r.request_type = 'STANDARD'
          AND r.request_status IN ('COMPLETED', 'READY_FOR_ACCEPTANCE')
          AND r.warranty_end_date IS NOT NULL
          AND c.user_id IS NOT NULL
          AND (r.warranty_end_date - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) IN (:daysList)
          AND NOT EXISTS (
            SELECT 1 FROM hrmss.notification n
            WHERE n.recipient_id = c.user_id
              AND n.request_id = r.request_id
              AND n.notification_type = 'WARRANTY_EXPIRING_SOON'
              AND ((n.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
                  = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
          )
        ORDER BY r.warranty_end_date, r.request_id
        LIMIT :limit`, { daysList, limit });
    },
  };
}
