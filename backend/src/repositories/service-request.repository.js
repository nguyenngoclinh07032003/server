import { pool } from '../config/database.js';
import {
  REQUEST_STATUS,
  HISTORY_REQUEST_STATUSES,
  QUOTATION_STATUS,
  QUOTATION_DECISION_METHOD,
} from '../constants/workflow.js';

export function createServiceRequestRepository(db = pool) {
  return {
    // 1. Public Service List: Lấy danh mục dịch vụ đang hoạt động kèm tên danh mục.
    async listAvailableServices() {
      const { rows } = await db.query(
        `SELECT s.service_id::text, s.category_id::text, s.service_name, s.description,
                s.base_price::text, s.is_active, c.category_name, c.description AS category_description
         FROM hrmss.service s
         JOIN hrmss.service_category c ON c.category_id = s.category_id
         WHERE s.is_active = TRUE AND c.is_active = TRUE
         ORDER BY c.category_id ASC, s.service_id ASC`,
      );
      return rows;
    },

    // Tìm các dịch vụ đang hoạt động theo danh sách ID.
    async findServicesByIds(serviceIds) {
      const { rows } = await db.query(
        `SELECT service_id::text, service_name, base_price::text, is_active
         FROM hrmss.service
         WHERE service_id = ANY($1::bigint[]) AND is_active = TRUE
         ORDER BY service_id ASC`,
        [serviceIds],
      );
      return rows;
    },

    // Tạo yêu cầu sửa chữa kèm các dịch vụ đã chọn và lịch sử trạng thái khởi tạo.
    async insertRequest({
      created_by,
      customer_id,
      request_code,
      problem_description,
      service_address_snapshot,
      contact_name_snapshot,
      contact_phone_snapshot,
      preferred_time,
      request_status = REQUEST_STATUS.PENDING,
      services = [],
    }) {
      const {
        rows: [reqRow],
      } = await db.query(
        `INSERT INTO hrmss.service_request (
           created_by, customer_id, request_code, problem_description,
           service_address_snapshot, contact_name_snapshot, contact_phone_snapshot,
           preferred_time, request_status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, ($8::timestamptz AT TIME ZONE 'UTC'), $9)
         RETURNING request_id::text, created_by::text, customer_id::text, request_code,
                   request_type, problem_description, service_address_snapshot,
                   contact_name_snapshot, contact_phone_snapshot, preferred_time,
                   request_status, created_at, updated_at`,
        [
          created_by,
          customer_id,
          request_code,
          problem_description,
          service_address_snapshot,
          contact_name_snapshot,
          contact_phone_snapshot,
          preferred_time ?? null,
          request_status,
        ],
      );

      const insertedServices = [];
      for (const s of services) {
        const {
          rows: [srvRow],
        } = await db.query(
          `INSERT INTO hrmss.service_request_service (
             service_id, request_id, service_name_snapshot, selected_price
           ) VALUES ($1, $2, $3, $4)
           RETURNING request_service_id::text, service_id::text, request_id::text,
                     service_name_snapshot, selected_price::text, created_at`,
          [s.service_id, reqRow.request_id, s.service_name, s.base_price],
        );
        insertedServices.push(srvRow);
      }

      await db.query(
        `INSERT INTO hrmss.request_status_history (
           changed_by, request_id, previous_status, new_status, changed_at, reason
         ) VALUES ($1, $2, NULL, $3, (statement_timestamp() AT TIME ZONE 'UTC'), 'Khách hàng tạo yêu cầu sửa chữa')`,
        [created_by, reqRow.request_id, request_status],
      );

      return { ...reqRow, services: insertedServices };
    },

    // Lấy tổng quan Customer Dashboard (Màn hình 23).
    async getCustomerDashboardSummary(customerId) {
      const {
        rows: [counts],
      } = await db.query(
        `SELECT
           COUNT(*)::int AS total_requests,
           COUNT(*) FILTER (WHERE request_status = 'PENDING')::int AS pending_requests,
           COUNT(*) FILTER (WHERE request_status NOT IN ('PENDING', 'COMPLETED', 'CLOSED', 'CANCELLED'))::int AS active_requests,
           COUNT(*) FILTER (WHERE request_status IN ('COMPLETED', 'CLOSED'))::int AS completed_requests,
           (SELECT COUNT(*)::int FROM hrmss.quotation q
            JOIN hrmss.service_request sr ON sr.request_id = q.request_id
            WHERE sr.customer_id = $1 AND q.quotation_status = 'SENT' AND q.customer_decision IS NULL) AS pending_quotations
         FROM hrmss.service_request
         WHERE customer_id = $1`,
        [customerId],
      );

      const { rows: recentRequests } = await db.query(
        `SELECT request_id::text, request_code, problem_description, request_status, preferred_time, created_at, updated_at
         FROM hrmss.service_request
         WHERE customer_id = $1
         ORDER BY request_id DESC LIMIT 5`,
        [customerId],
      );

      return {
        counts: counts ?? {
          total_requests: 0,
          pending_requests: 0,
          active_requests: 0,
          completed_requests: 0,
          pending_quotations: 0,
        },
        recent_requests: recentRequests,
      };
    },

    // Lấy danh sách yêu cầu của một khách hàng có phân trang và lọc trạng thái (Màn hình 24).
    async listRequestsByCustomer(customerId, { page = 1, limit = 20, status } = {}) {
      const values = [customerId];
      const conditions = ['r.customer_id = $1'];
      if (status) {
        values.push(status);
        conditions.push(`r.request_status = $${values.length}`);
      }
      const where = `WHERE ${conditions.join(' AND ')}`;
      const offset = (page - 1) * limit;

      const {
        rows: [result],
      } = await db.query(
        `WITH filtered AS (
           SELECT r.request_id::text, r.customer_id::text, r.request_code, r.request_type,
                  r.problem_description, r.service_address_snapshot, r.contact_name_snapshot,
                  r.contact_phone_snapshot, r.preferred_time, r.request_status, r.created_at, r.updated_at
           FROM hrmss.service_request r
           ${where}
         ), page_rows AS (
           SELECT * FROM filtered ORDER BY request_id::bigint DESC
           LIMIT $${values.length + 1} OFFSET $${values.length + 2}
         )
         SELECT (SELECT count(*)::text FROM filtered) AS total,
                COALESCE((SELECT json_agg(page_rows ORDER BY request_id::bigint DESC) FROM page_rows), '[]'::json) AS items`,
        [...values, limit, offset],
      );

      return { items: result.items, total: result.total };
    },

    // Lấy lịch sử dịch vụ đã hoàn tất/đóng/hủy kèm hóa đơn & thanh toán (Màn hình 26 - UC 104-108).
    async listServiceHistoryByCustomer(customerId, { page = 1, limit = 20 } = {}) {
      const offset = (page - 1) * limit;
      const {
        rows: [result],
      } = await db.query(
        `WITH filtered AS (
           SELECT r.request_id::text, r.request_code, r.request_type, r.problem_description,
                  r.service_address_snapshot, r.request_status, r.warranty_start_date, r.warranty_end_date,
                  r.created_at, r.updated_at,
                  COALESCE((
                    SELECT json_agg(json_build_object(
                      'invoice_id', i.invoice_id::text,
                      'invoice_reference', i.invoice_reference,
                      'invoice_amount', i.invoice_amount::text,
                      'invoice_status', i.invoice_status,
                      'issued_date', i.issued_date
                    ) ORDER BY i.invoice_id ASC)
                    FROM hrmss.invoice_record i WHERE i.request_id = r.request_id
                  ), '[]'::json) AS invoices,
                  COALESCE((
                    SELECT json_agg(json_build_object(
                      'payment_id', p.payment_id::text,
                      'amount', p.amount::text,
                      'payment_method', p.payment_method,
                      'payment_status', p.payment_status,
                      'paid_at', p.paid_at
                    ) ORDER BY p.payment_id ASC)
                    FROM hrmss.payment p WHERE p.request_id = r.request_id
                  ), '[]'::json) AS payments
           FROM hrmss.service_request r
           WHERE r.customer_id = $1 AND r.request_status = ANY($2::varchar[])
         ), page_rows AS (
           SELECT * FROM filtered ORDER BY request_id::bigint DESC
           LIMIT $3 OFFSET $4
         )
         SELECT (SELECT count(*)::text FROM filtered) AS total,
                COALESCE((SELECT json_agg(page_rows ORDER BY request_id::bigint DESC) FROM page_rows), '[]'::json) AS items`,
        [customerId, HISTORY_REQUEST_STATUSES, limit, offset],
      );
      return { items: result.items, total: result.total };
    },

    // Lấy chi tiết một yêu cầu kèm dịch vụ, lịch sử trạng thái, báo giá, lượt sửa chữa và hóa đơn.
    async findRequestDetail(requestId, customerId = null) {
      const conditions = ['r.request_id = $1'];
      const values = [requestId];
      if (customerId) {
        values.push(customerId);
        conditions.push(`r.customer_id = $2`);
      }

      const {
        rows: [req],
      } = await db.query(
        `SELECT r.request_id::text, r.created_by::text, r.customer_id::text, r.request_code,
                r.request_type, r.warranty_start_date, r.warranty_end_date,
                r.problem_description, r.service_address_snapshot, r.contact_name_snapshot,
                r.contact_phone_snapshot, r.preferred_time, r.request_status,
                r.payment_due_date, r.created_at, r.updated_at
         FROM hrmss.service_request r
         WHERE ${conditions.join(' AND ')}`,
        values,
      );
      if (!req) return null;

      const [servicesRes, historyRes, quotationsRes, visitsRes, invoicesRes] = await Promise.all([
        db.query(
          `SELECT request_service_id::text, service_id::text, service_name_snapshot, selected_price::text, notes
           FROM hrmss.service_request_service WHERE request_id = $1 ORDER BY request_service_id ASC`,
          [requestId],
        ),
        db.query(
          `SELECT history_id::text, previous_status, new_status, changed_at, reason
           FROM hrmss.request_status_history WHERE request_id = $1 ORDER BY history_id ASC`,
          [requestId],
        ),
        db.query(
          `SELECT q.quotation_id::text, q.quotation_code, q.quotation_type, q.quotation_status,
                  q.total_amount::text, q.sent_at, q.customer_decision, q.decided_at, q.rejection_reason,
                  COALESCE((
                    SELECT json_agg(json_build_object(
                      'quotation_item_id', qi.quotation_item_id::text,
                      'item_type', qi.item_type,
                      'description_snapshot', qi.description_snapshot,
                      'quantity', qi.quantity::text,
                      'unit_price', qi.unit_price::text
                    ) ORDER BY qi.quotation_item_id ASC)
                    FROM hrmss.quotation_item qi WHERE qi.quotation_id = q.quotation_id
                  ), '[]'::json) AS items
           FROM hrmss.quotation q WHERE q.request_id = $1 ORDER BY q.quotation_id ASC`,
          [requestId],
        ),
        db.query(
          `SELECT visit_id::text, visit_number, scheduled_start, scheduled_end, visit_status,
                  work_performed, testing_result, handover_result, technical_completed_at
           FROM hrmss.repair_visit WHERE request_id = $1 ORDER BY visit_number ASC`,
          [requestId],
        ),
        db.query(
          `SELECT invoice_id::text, invoice_reference, issued_date, invoice_amount::text, invoice_status, notes
           FROM hrmss.invoice_record WHERE request_id = $1 ORDER BY invoice_id ASC`,
          [requestId],
        ),
      ]);

      return {
        ...req,
        services: servicesRes.rows,
        status_history: historyRes.rows,
        quotations: quotationsRes.rows,
        visits: visitsRes.rows,
        invoices: invoicesRes.rows,
      };
    },

    // Đọc và khóa dòng yêu cầu để hủy an toàn trong transaction.
    async findRequestForUpdate(requestId, customerId) {
      const { rows } = await db.query(
        `SELECT request_id::text, customer_id::text, request_code, request_status
         FROM hrmss.service_request
         WHERE request_id = $1 AND customer_id = $2 FOR UPDATE`,
        [requestId, customerId],
      );
      return rows[0] ?? null;
    },

    // Chuyển trạng thái yêu cầu sang CANCELLED và lưu lịch sử.
    async cancelRequest({ requestId, userId, previousStatus, reason }) {
      const {
        rows: [updated],
      } = await db.query(
        `UPDATE hrmss.service_request
         SET request_status = $2, updated_at = (statement_timestamp() AT TIME ZONE 'UTC')
         WHERE request_id = $1
         RETURNING request_id::text, customer_id::text, request_code, request_status, updated_at`,
        [requestId, REQUEST_STATUS.CANCELLED],
      );
      await db.query(
        `INSERT INTO hrmss.request_status_history (
           changed_by, request_id, previous_status, new_status, changed_at, reason
         ) VALUES ($1, $2, $3, $4, (statement_timestamp() AT TIME ZONE 'UTC'), $5)`,
        [userId, requestId, previousStatus, REQUEST_STATUS.CANCELLED, reason],
      );
      return updated;
    },

    // Lấy danh sách báo giá của khách hàng (Màn hình 25 - UC 53-57).
    async listQuotationsByCustomer(customerId) {
      const { rows } = await db.query(
        `SELECT q.quotation_id::text, q.request_id::text, sr.request_code,
                q.quotation_code, q.quotation_type, q.quotation_status,
                q.total_amount::text, q.sent_at, q.customer_decision, q.decided_at,
                q.decision_method, q.rejection_reason, q.created_at, q.updated_at,
                COALESCE((
                  SELECT json_agg(json_build_object(
                    'quotation_item_id', qi.quotation_item_id::text,
                    'item_type', qi.item_type,
                    'description_snapshot', qi.description_snapshot,
                    'quantity', qi.quantity::text,
                    'unit_price', qi.unit_price::text
                  ) ORDER BY qi.quotation_item_id ASC)
                  FROM hrmss.quotation_item qi WHERE qi.quotation_id = q.quotation_id
                ), '[]'::json) AS items
         FROM hrmss.quotation q
         JOIN hrmss.service_request sr ON sr.request_id = q.request_id
         WHERE sr.customer_id = $1
         ORDER BY q.quotation_id DESC`,
        [customerId],
      );
      return rows;
    },

    // Tìm và khóa báo giá thuộc về khách hàng để ghi nhận quyết định.
    async findQuotationForUpdate(quotationId, customerId) {
      const { rows } = await db.query(
        `SELECT q.quotation_id::text, q.request_id::text, q.quotation_code, q.quotation_type,
                q.quotation_status, q.total_amount::text, q.customer_decision
         FROM hrmss.quotation q
         JOIN hrmss.service_request sr ON sr.request_id = q.request_id
         WHERE q.quotation_id = $1 AND sr.customer_id = $2
         FOR UPDATE OF q`,
        [quotationId, customerId],
      );
      return rows[0] ?? null;
    },

    // Ghi nhận quyết định chấp nhận hoặc từ chối báo giá của khách hàng.
    async recordQuotationDecision({ quotationId, userId, decision, rejection_reason }) {
      const newStatus = decision === 'APPROVED' ? QUOTATION_STATUS.APPROVED : QUOTATION_STATUS.REJECTED;
      const {
        rows: [updated],
      } = await db.query(
        `UPDATE hrmss.quotation
         SET quotation_status = $2,
             customer_decision = $3,
             decided_at = (statement_timestamp() AT TIME ZONE 'UTC'),
             decision_recorded_by = $4,
             decision_method = $5,
             rejection_reason = $6,
             updated_at = (statement_timestamp() AT TIME ZONE 'UTC')
         WHERE quotation_id = $1
         RETURNING quotation_id::text, request_id::text, quotation_code, quotation_type,
                   quotation_status, total_amount::text, customer_decision, decided_at,
                   decision_method, rejection_reason, updated_at`,
        [
          quotationId,
          newStatus,
          decision,
          userId,
          QUOTATION_DECISION_METHOD,
          rejection_reason ?? null,
        ],
      );
      return updated;
    },
  };
}
