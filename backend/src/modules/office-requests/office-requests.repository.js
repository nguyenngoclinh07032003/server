import { Op } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { containsLike } from '../../shared/utils/sql-like.js';

const LIST_ATTRIBUTES = ['request_id', 'request_code', 'request_type', 'request_source', 'request_status', 'original_request_id',
  'contact_name_snapshot', 'contact_phone_snapshot', 'service_address_snapshot', 'preferred_time', 'preferred_time_end',
  'estimated_total', 'created_at', 'updated_at'];

// Truy vấn cho văn phòng: danh sách / tìm đơn, khách hotline, hủy đơn (văn phòng hoặc hệ thống). Chỉ SQL qua ORM.
export function createOfficeRequestsRepository(context) {
  const { models, options, database } = ormContext(context);
  const {
    service_request: Request, customer: Customer, request_status_history: History, repair_visit: Visit,
    technician_assignment: Assignment, quotation: Quotation,
  } = models;

  return {
    async listRequests({ statuses, search, requestType, source, customerId, limit, offset }) {
      const where = {};
      if (statuses) where.request_status = { [Op.in]: statuses };
      if (customerId) where.customer_id = customerId;
      if (requestType) where.request_type = requestType;
      if (source) where.request_source = source;
      if (search) {
        const like = containsLike(search);
        where[Op.or] = [{ request_code: like }, { contact_name_snapshot: like }, { contact_phone_snapshot: like }];
      }
      const { rows, count } = await Request.findAndCountAll({
        ...options, where, attributes: LIST_ATTRIBUTES,
        include: [{ model: Customer, as: 'customer', required: false, attributes: ['customer_id', 'customer_name', 'user_id'] }],
        order: [['created_at', 'DESC'], ['request_id', 'DESC']],
        limit, offset,
      });
      return { rows: rows.map((r) => r.get({ plain: true })), count };
    },

    async findRequest(requestId, { forUpdate = false } = {}) {
      return Request.findOne({
        ...options, where: { request_id: requestId }, raw: true,
        attributes: ['request_id', 'request_code', 'customer_id', 'request_type', 'request_source', 'request_status',
          'original_request_id', 'preferred_time'],
        ...(forUpdate ? { lock: true } : {}),
      });
    },

    // Lúc đơn chuyển COMPLETED gần nhất (tính hạn khắc phục 3 ngày).
    async completedAt(requestId) {
      const row = await History.findOne({ ...options, where: { request_id: requestId, new_status: 'COMPLETED' },
        attributes: ['changed_at'], order: [['history_id', 'DESC']], raw: true });
      return row?.changed_at ?? null;
    },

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

    async createCustomer(fields) {
      const row = await Customer.create(fields, { ...options });
      return row.get({ plain: true });
    },

    // Văn phòng / hệ thống hủy đơn: kết thúc phân công, hủy lượt đến và báo giá đang chờ, ghi lịch sử (changedBy null = hệ thống).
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
