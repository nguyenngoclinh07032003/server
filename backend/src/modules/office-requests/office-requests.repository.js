import { Op, QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';
import { containsLike } from '../../shared/utils/sql-like.js';

// Các cột của đơn cần cho danh sách văn phòng.
const LIST_ATTRIBUTES = ['request_id', 'request_code', 'request_type', 'request_source', 'request_status', 'original_request_id',
  'contact_name_snapshot', 'contact_phone_snapshot', 'service_address_snapshot', 'preferred_time', 'preferred_time_end',
  'estimated_total', 'created_at', 'updated_at'];

// Truy vấn cho văn phòng: danh sách / tìm đơn, khách hotline, hủy đơn (văn phòng hoặc hệ thống). SQL qua ORM, riêng latestTechnicians dùng SQL thuần (tham số $).
export function createOfficeRequestsRepository(context) {
  const { models, options, database } = ormContext(context);
  const {
    service_request: Request, customer: Customer, request_status_history: History, repair_visit: Visit,
    technician_assignment: Assignment, quotation: Quotation,
  } = models;
  const requests = createBaseRepository(context, { model: 'service_request', idColumn: 'request_id' });

  return {
    // Thợ CHÍNH của các đơn trong trang danh sách (1 query cho cả trang): phân công không bị hủy mới nhất mỗi đơn
    // (ACTIVE khi đang làm, ENDED khi đã xong; bỏ qua thợ phụ). Trả Map request_id -> { technician_id, full_name, employee_code, assignment_status }.
    // SQL thuần (DISTINCT ON lấy dòng mới nhất mỗi đơn): bản include ORM tốn CPU Node gấp nhiều lần (đo TC-PERF-003, 14/12/2026).
    async latestTechnicians(requestIds) {
      if (!requestIds.length) return new Map();
      const rows = await database.query(`
        SELECT DISTINCT ON (v.request_id) v.request_id, a.technician_id, a.assignment_status,
               u.username, u.employee_code, p.full_name
          FROM hrmss.technician_assignment a
          JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
          LEFT JOIN hrmss.user_account u ON u.user_id = a.technician_id
          LEFT JOIN hrmss.user_information p ON p.user_id = u.user_id
         WHERE v.request_id = ANY($ids::bigint[]) AND a.assignment_role = 'LEAD' AND a.assignment_status <> 'CANCELLED'
         ORDER BY v.request_id, a.assignment_id DESC`,
      { ...options, type: QueryTypes.SELECT, bind: { ids: requestIds.map(String) } });
      return new Map(rows.map((row) => [String(row.request_id), {
        technician_id: row.technician_id,
        full_name: row.full_name ?? row.username ?? null,
        employee_code: row.employee_code ?? null,
        assignment_status: row.assignment_status,
      }]));
    },

    // Danh sách đơn có lọc / tìm / phân trang; trả { rows, count }.
    // sort/order đã qua whitelist ở validator; preferred_time có thể NULL -> luôn xếp cuối. request_id làm khóa phụ để phân trang ổn định.
    async listRequests({ statuses, search, requestType, source, customerId, customerUserId, sort = 'created_at', order = 'desc', limit, offset }) {
      const dir = order === 'asc' ? 'ASC' : 'DESC';
      const where = {};
      if (statuses) where.request_status = { [Op.in]: statuses };
      if (customerId) where.customer_id = customerId;
      if (requestType) where.request_type = requestType;
      if (source) where.request_source = source;
      if (search) {
        const like = containsLike(search);
        where[Op.or] = [{ request_code: like }, { contact_name_snapshot: like }, { contact_phone_snapshot: like }];
      }
      return requests.findPage({
        where, attributes: LIST_ATTRIBUTES,
        // customerUserId: chỉ lấy đơn của hồ sơ khách gắn với tài khoản đó (INNER JOIN).
        include: [{ model: Customer, as: 'customer', attributes: ['customer_id', 'customer_name', 'user_id'],
          ...(customerUserId ? { required: true, where: { user_id: customerUserId } } : { required: false }) }],
        order: [[sort, `${dir} NULLS LAST`], ['request_id', dir]],
        limit, offset,
      });
    },

    // Thông tin cơ bản của đơn; forUpdate = true thì khóa dòng. Null nếu không có.
    async findRequest(requestId, { forUpdate = false } = {}) {
      return Request.findOne({
        ...options, where: { request_id: requestId }, raw: true,
        attributes: ['request_id', 'request_code', 'customer_id', 'request_type', 'request_source', 'request_status',
          'original_request_id', 'preferred_time'],
        ...(forUpdate ? { lock: true } : {}),
      });
    },

    // Chỉ các cột dựng thẻ bảo hành của đơn gốc (chi tiết đơn bảo hành / khắc phục), không đọc cả đơn.
    findWarrantyFields(requestId) {
      return Request.findOne({
        ...options, where: { request_id: requestId }, raw: true,
        attributes: ['request_id', 'request_code', 'request_type', 'request_status', 'warranty_days', 'warranty_start_date',
          'warranty_end_date', 'membership_tier_code', 'membership_support_days', 'membership_support_end_date'],
      });
    },

    // Lúc đơn chuyển COMPLETED gần nhất (tính hạn khắc phục 3 ngày).
    async completedAt(requestId) {
      const row = await History.findOne({ ...options, where: { request_id: requestId, new_status: 'COMPLETED' },
        attributes: ['changed_at'], order: [['history_id', 'DESC']], raw: true });
      return row?.changed_at ?? null;
    },

    // Hồ sơ khách theo customer_id (null nếu không có).
    findCustomerById(customerId) {
      return Customer.findOne({ ...options, where: { customer_id: customerId }, raw: true });
    },

    // Khách theo SĐT (0xxx hoặc +84xxx), ưu tiên hồ sơ có tài khoản app, rồi hồ sơ mới nhất.
    findCustomerByPhone(phones) {
      return Customer.findOne({
        ...options, where: { phone: { [Op.in]: phones } }, raw: true,
        order: [[database.literal('user_id IS NULL'), 'ASC'], ['customer_id', 'DESC']],
      });
    },

    // Tạo hồ sơ khách (không tài khoản), trả về object thường.
    async createCustomer(fields) {
      const row = await Customer.create(fields, { ...options });
      return row.get({ plain: true });
    },

    // Văn phòng / hệ thống hủy đơn: kết thúc phân công, hủy lượt đến và báo giá đang chờ, ghi lịch sử (changedBy null = hệ thống).
    // Lưu ý: không tự kiểm tra trạng thái đơn — nơi gọi phải khóa đơn và kiểm tra trước.
    async cancelByStaff({ requestId, from, changedBy = null, reason }) {
      const visits = await Visit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
      const visitIds = visits.map((v) => v.visit_id);
      if (visitIds.length) {
        await Assignment.update(
          { assignment_status: 'CANCELLED', ended_at: new Date(), end_reason: `Đơn bị hủy: ${reason}` },
          { ...options, where: { visit_id: { [Op.in]: visitIds }, assignment_status: 'ACTIVE' } },
        );
        await Visit.update({ visit_status: 'CANCELLED' },
          { ...options, where: { request_id: requestId, visit_status: { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] } } });
      }
      await Quotation.update({ quotation_status: 'REJECTED', rejection_reason: `Đơn bị hủy: ${reason}` },
        { ...options, where: { request_id: requestId, quotation_status: { [Op.in]: ['DRAFT', 'SENT', 'REVISION_REQUESTED'] } } });
      await Request.update({ request_status: 'CANCELLED_BY_STAFF' }, { ...options, where: { request_id: requestId } });
      await History.create({ request_id: requestId, changed_by: changedBy, previous_status: from, new_status: 'CANCELLED_BY_STAFF', reason },
        { ...options });
    },
  };
}
