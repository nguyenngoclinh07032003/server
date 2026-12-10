import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { CLOSED_STATUSES } from './reports.validator.js';

// Truy vấn tổng hợp (chỉ đọc) cho báo cáo của Manager.
// Thời gian trong DB là UTC không múi giờ: from/to truyền vào là chuỗi UTC 'YYYY-MM-DD HH:mm:ss.SSS'
// (to là mốc LOẠI TRỪ); gom theo ngày Việt Nam bằng cách cộng 7 giờ.
const NOW_UTC = "(now() AT TIME ZONE 'UTC')";
const VN_DAY = (col) => `to_char(${col} + interval '7 hours', 'YYYY-MM-DD')`;
const IN_PERIOD = (col) => `${col} >= CAST(:from AS timestamp) AND ${col} < CAST(:to AS timestamp)`;

// Thợ đang làm việc: cùng điều kiện với dispatch (tài khoản ACTIVE, role TECHNICIAN, chưa nghỉ việc).
const TECHNICIANS_SQL = `
WITH techs AS (
  SELECT u.user_id, u.employee_code, COALESCE(p.full_name, u.username) AS full_name,
         COALESCE(p.is_accepting_jobs, TRUE) AS accepting
  FROM hrmss.user_account u
  JOIN hrmss.role ro ON ro.role_id = u.role_id AND ro.role_code = 'TECHNICIAN'
  LEFT JOIN hrmss.user_information p ON p.user_id = u.user_id
  WHERE u.account_status = 'ACTIVE' AND COALESCE(p.employment_status, 'active') = 'active'
),
-- Phân công theo thợ: đang giữ (hiện tại) và các mốc trong kỳ.
-- ended_early: phân công kết thúc khi chưa xong (thợ trả việc, văn phòng đổi thợ, đơn bị hủy).
-- late_arrivals: lần check-in trong kỳ của đơn có ghi mức trễ (soft / mid / severe).
stats AS (
  SELECT a.technician_id,
         count(*) FILTER (WHERE a.assignment_status = 'ACTIVE')::int AS active_jobs,
         count(*) FILTER (WHERE ${IN_PERIOD('a.assigned_at')})::int AS assigned,
         count(*) FILTER (WHERE ${IN_PERIOD('a.completed_at')})::int AS completed,
         count(*) FILTER (WHERE a.assignment_status = 'CANCELLED' AND ${IN_PERIOD('a.ended_at')})::int AS ended_early,
         count(*) FILTER (WHERE ${IN_PERIOD('a.arrived_at')} AND r.late_tier IN ('soft', 'mid', 'severe'))::int AS late_arrivals
  FROM hrmss.technician_assignment a
  JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
  JOIN hrmss.service_request r ON r.request_id = v.request_id
  GROUP BY a.technician_id
),
-- Đánh giá của khách trong kỳ.
reviews AS (
  SELECT cr.technician_id, avg(cr.rating) AS rating_avg, count(*)::int AS review_count
  FROM hrmss.customer_review cr
  WHERE ${IN_PERIOD('cr.created_at')}
  GROUP BY cr.technician_id
)
SELECT t.user_id, t.employee_code, t.full_name, t.accepting,
       COALESCE(s.active_jobs, 0) AS active_jobs, COALESCE(s.assigned, 0) AS assigned,
       COALESCE(s.completed, 0) AS completed, COALESCE(s.ended_early, 0) AS ended_early,
       COALESCE(s.late_arrivals, 0) AS late_arrivals, rv.rating_avg, COALESCE(rv.review_count, 0) AS review_count
FROM techs t
LEFT JOIN stats s ON s.technician_id = t.user_id
LEFT JOIN reviews rv ON rv.technician_id = t.user_id
ORDER BY active_jobs DESC, t.full_name ASC, t.user_id ASC`;

// Danh sách việc: đơn chưa đóng + lượt đến mới nhất + phân công ACTIVE của thợ CHÍNH lượt đó (nếu có; thợ phụ không tính).
const JOBS_FROM = `
FROM hrmss.service_request r
LEFT JOIN LATERAL (
  SELECT v.visit_id, v.visit_status, v.scheduled_start, v.follow_up_reason, v.remaining_work,
         a.assignment_id, a.technician_id, a.travel_started_at, a.arrived_at
  FROM hrmss.repair_visit v
  LEFT JOIN hrmss.technician_assignment a ON a.visit_id = v.visit_id AND a.assignment_status = 'ACTIVE' AND a.assignment_role = 'LEAD'
  WHERE v.request_id = r.request_id
  ORDER BY v.visit_number DESC
  LIMIT 1
) cur ON TRUE
LEFT JOIN hrmss.user_account tu ON tu.user_id = cur.technician_id
LEFT JOIN hrmss.user_information tp ON tp.user_id = cur.technician_id
WHERE r.request_status NOT IN (:closed)
  AND (CAST(:status AS text) IS NULL OR r.request_status = :status)
  AND (CAST(:technicianId AS bigint) IS NULL OR cur.technician_id = CAST(:technicianId AS bigint))`;

// Điều kiện và thứ tự theo từng view (chỉ lấy từ bảng này, không ghép chuỗi từ input).
const VIEWS = {
  OPEN: { where: '', order: 'r.created_at DESC, r.request_id DESC' },
  PENDING: {
    where: `AND (r.request_status = 'RECEIVED' OR (r.request_status = 'ASSIGNED' AND cur.travel_started_at IS NULL))`,
    order: 'r.created_at ASC, r.request_id ASC',
  },
  OVERDUE: {
    where: `AND r.request_status IN ('RECEIVED', 'ASSIGNED') AND cur.arrived_at IS NULL
            AND COALESCE(cur.scheduled_start, r.preferred_time) < ${NOW_UTC}`,
    order: 'COALESCE(cur.scheduled_start, r.preferred_time) ASC, r.request_id ASC',
  },
  FOLLOW_UP: { where: 'AND cur.follow_up_reason IS NOT NULL', order: 'r.updated_at DESC, r.request_id DESC' },
};

export function createReportsRepository(context) {
  const { options, database } = ormContext(context);
  // Chạy SELECT raw SQL với tham số đặt tên (:from, :to...), trả mảng dòng.
  const select = (sql, replacements) => database.query(sql, { ...options, replacements, type: QueryTypes.SELECT });

  return {
    // Đơn TẠO trong kỳ: tổng, theo loại, theo nguồn.
    async createdTotals(period) {
      const [row] = await select(`
        SELECT count(*)::int AS created,
               count(*) FILTER (WHERE request_type = 'STANDARD')::int AS standard,
               count(*) FILTER (WHERE request_type = 'WARRANTY')::int AS warranty,
               count(*) FILTER (WHERE request_source = 'APP')::int AS source_app,
               count(*) FILTER (WHERE request_source = 'HOTLINE')::int AS source_hotline,
               count(*) FILTER (WHERE request_source = 'REWORK')::int AS source_rework
        FROM hrmss.service_request WHERE ${IN_PERIOD('created_at')}`, period);
      return row;
    },

    // Đơn tạo trong kỳ theo trạng thái HIỆN TẠI.
    statusBreakdown(period) {
      return select(`
        SELECT request_status AS status, count(*)::int AS count
        FROM hrmss.service_request WHERE ${IN_PERIOD('created_at')}
        GROUP BY request_status ORDER BY count DESC, request_status ASC`, period);
    },

    // Số đơn hoàn thành / bị hủy TRONG kỳ (theo lịch sử trạng thái, không phụ thuộc ngày tạo đơn).
    async closedTotals(period) {
      const [row] = await select(`
        SELECT count(DISTINCT request_id) FILTER (WHERE new_status = 'COMPLETED')::int AS completed,
               count(DISTINCT request_id) FILTER (WHERE new_status IN ('CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF'))::int AS cancelled
        FROM hrmss.request_status_history WHERE ${IN_PERIOD('changed_at')}`, period);
      return row;
    },

    // Doanh thu theo ngày hoàn tất (giờ Việt Nam): đơn có mốc COMPLETED đầu tiên trong kỳ, cộng final_bill_amount
    // (số tiền cuối của hóa đơn billing chốt khi nghiệm thu). missing = đơn hoàn tất chưa có số tiền (dữ liệu cũ).
    revenue(period) {
      return select(`
        WITH done AS (
          SELECT request_id, min(changed_at) AS done_at
          FROM hrmss.request_status_history
          WHERE new_status = 'COMPLETED' AND ${IN_PERIOD('changed_at')}
          GROUP BY request_id)
        SELECT ${VN_DAY('d.done_at')} AS day,
               COALESCE(sum(r.final_bill_amount), 0)::float8 AS amount,
               count(r.final_bill_amount)::int AS counted,
               (count(*) - count(r.final_bill_amount))::int AS missing
        FROM done d JOIN hrmss.service_request r ON r.request_id = d.request_id
        GROUP BY 1`, period);
    },

    // Theo từng ngày (giờ Việt Nam): số đơn tạo và số đơn hoàn thành.
    async daily(period) {
      const [created, completed] = await Promise.all([
        select(`SELECT ${VN_DAY('created_at')} AS day, count(*)::int AS count
                FROM hrmss.service_request WHERE ${IN_PERIOD('created_at')} GROUP BY 1`, period),
        select(`SELECT ${VN_DAY('changed_at')} AS day, count(DISTINCT request_id)::int AS count
                FROM hrmss.request_status_history WHERE new_status = 'COMPLETED' AND ${IN_PERIOD('changed_at')} GROUP BY 1`, period),
      ]);
      return { created, completed };
    },

    // Đơn đang mở ngay lúc này, theo trạng thái (không phụ thuộc kỳ).
    openByStatus() {
      return select(`
        SELECT request_status AS status, count(*)::int AS count
        FROM hrmss.service_request WHERE request_status NOT IN (:closed)
        GROUP BY request_status`, { closed: CLOSED_STATUSES });
    },

    // Thống kê từng thợ đang làm việc trong kỳ (xem TECHNICIANS_SQL).
    technicianStats(period) {
      return select(TECHNICIANS_SQL, period);
    },

    // Danh sách việc theo view (OPEN/PENDING/OVERDUE/FOLLOW_UP) có phân trang, kèm tổng số dòng.
    // Lưu ý: view phải là key của VIEWS (đã qua validator) vì where/order được ghép thẳng vào SQL.
    async listJobs({ view, status = null, technicianId = null, limit, offset, period = null }) {
      const { where, order } = VIEWS[view];
      const filter = period ? `${where} AND ${IN_PERIOD('r.created_at')}` : where;
      const params = { closed: CLOSED_STATUSES, status, technicianId, limit, offset, ...period };
      const [items, [{ total }]] = await Promise.all([
        select(`
          SELECT r.request_id, r.request_code, r.request_status, r.request_type, r.request_source,
                 r.contact_name_snapshot, r.service_address_snapshot, r.preferred_time, r.preferred_time_end,
                 r.late_tier, r.created_at, r.updated_at,
                 cur.visit_id, cur.visit_status, cur.scheduled_start, cur.follow_up_reason, cur.remaining_work,
                 cur.assignment_id, cur.technician_id, cur.travel_started_at, cur.arrived_at,
                 COALESCE(tp.full_name, tu.username) AS technician_name, tu.employee_code AS technician_code,
                 ${NOW_UTC} AS now_utc
          ${JOBS_FROM} ${filter}
          ORDER BY ${order}
          LIMIT :limit OFFSET :offset`, params),
        select(`SELECT count(*)::int AS total ${JOBS_FROM} ${filter}`, params),
      ]);
      return { items, total };
    },
  };
}
