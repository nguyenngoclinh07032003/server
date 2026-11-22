import { Op } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Truy vấn cho bước văn phòng: nghiệm thu (WF2) và thẩm định bảo hành (WF4). Chỉ SQL qua ORM, không có nghiệp vụ.
export function createOfficeReviewsRepository(context) {
  const { models, options } = ormContext(context);
  const {
    service_request: Request, request_status_history: History, repair_visit: Visit,
    technician_assignment: Assignment, repair_result_review: ResultReview, customer: Customer,
    schedule_change_history: ScheduleChange, user_account: UserAccount, user_information: UserInformation,
  } = models;
  const EXTENSION_ATTRIBUTES = ['visit_id', 'request_id', 'visit_number', 'visit_status', 'scheduled_start', 'scheduled_end',
    'extension_status', 'extension_requested_at', 'proposed_end', 'extension_reason', 'extension_decided_at', 'extension_decision_notes'];

  return {
    async findRequest(requestId, { forUpdate = false } = {}) {
      return Request.findOne({
        ...options, where: { request_id: requestId }, raw: true,
        attributes: ['request_id', 'request_code', 'customer_id', 'request_type', 'request_status', 'original_request_id',
          'warranty_days', 'warranty_start_date', 'warranty_end_date'],
        ...(forUpdate ? { lock: true } : {}),
      });
    },

    async changeStatus({ requestId, from, to, changedBy, reason, fields = {} }) {
      await Request.update({ ...fields, request_status: to }, { ...options, where: { request_id: requestId } });
      await History.create({ request_id: requestId, changed_by: changedBy, previous_status: from, new_status: to, reason }, { ...options });
    },

    async latestVisit(requestId) {
      return Visit.findOne({ ...options, where: { request_id: requestId }, order: [['visit_number', 'DESC']],
        attributes: ['visit_id', 'visit_status'], raw: true });
    },

    async cancelScheduledVisits(requestId) {
      await Visit.update({ visit_status: 'CANCELLED' }, { ...options, where: { request_id: requestId, visit_status: 'SCHEDULED' } });
    },

    // Thợ đã làm lượt gần nhất (để báo khi văn phòng nghiệm thu).
    async technicianOfVisit(visitId) {
      const row = await Assignment.findOne({ ...options, where: { visit_id: visitId, assignment_status: { [Op.ne]: 'CANCELLED' } },
        order: [['assignment_id', 'DESC']], attributes: ['technician_id'], raw: true });
      return row?.technician_id ?? null;
    },

    async insertResultReview(fields) {
      await ResultReview.create(fields, { ...options });
    },

    // Hàng chờ của văn phòng: đơn chờ nghiệm thu / chờ thẩm định bảo hành, cũ nhất trước.
    async listQueue(statuses, { limit, offset }) {
      const { rows, count } = await Request.findAndCountAll({
        ...options,
        where: { request_status: { [Op.in]: statuses } },
        attributes: ['request_id', 'request_code', 'request_type', 'request_status', 'original_request_id',
          'contact_name_snapshot', 'service_address_snapshot', 'problem_description', 'created_at', 'updated_at'],
        include: [{ model: Customer, as: 'customer', required: false, attributes: ['customer_name'] }],
        order: [['updated_at', 'ASC']],
        limit, offset,
      });
      return { rows: rows.map((r) => r.get({ plain: true })), count };
    },

    // ---- Gia hạn lượt đến ----
    async pendingExtensionVisit(requestId) {
      return Visit.findOne({ ...options, where: { request_id: requestId, extension_status: 'PENDING' },
        attributes: EXTENSION_ATTRIBUTES, raw: true });
    },

    async activeAssignmentOfVisit(visitId) {
      return Assignment.findOne({ ...options, where: { visit_id: visitId, assignment_status: 'ACTIVE' },
        attributes: ['assignment_id', 'technician_id'], raw: true });
    },

    async updateVisit(visitId, fields) {
      await Visit.update(fields, { ...options, where: { visit_id: visitId } });
    },

    async insertScheduleChange(fields) {
      await ScheduleChange.create(fields, { ...options });
    },

    // Danh sách đề nghị gia hạn (statuses = null: mọi trạng thái); kèm đơn và thợ đang làm.
    async listExtensions(statuses, { limit, offset }) {
      const { rows, count } = await Visit.findAndCountAll({
        ...options,
        where: { extension_status: statuses ? { [Op.in]: statuses } : { [Op.ne]: null } },
        attributes: EXTENSION_ATTRIBUTES,
        include: [
          { model: Request, as: 'request', required: true, attributes: ['request_id', 'request_code', 'request_status'] },
          {
            model: Assignment, as: 'assignments', required: false, where: { assignment_status: 'ACTIVE' },
            attributes: ['assignment_id', 'technician_id'],
            include: [{ model: UserAccount, as: 'technician', required: false, attributes: ['user_id', 'username', 'employee_code'],
              include: [{ model: UserInformation, as: 'profile', required: false, attributes: ['full_name'] }] }],
          },
        ],
        order: [['extension_requested_at', 'DESC'], ['visit_id', 'DESC']],
        limit, offset, distinct: true,
      });
      return { rows: rows.map((r) => r.get({ plain: true })), count };
    },
  };
}
