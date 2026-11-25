import { Op } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';

// Truy vấn cho bước văn phòng: nghiệm thu (WF2) và thẩm định bảo hành (WF4). Chỉ SQL qua ORM, không có nghiệp vụ.
export function createOfficeReviewsRepository(context) {
  const { models, options } = ormContext(context);
  const {
    service_request: Request, request_status_history: History, repair_visit: Visit,
    technician_assignment: Assignment, repair_result_review: ResultReview, customer: Customer,
    schedule_change_history: ScheduleChange, user_account: UserAccount, user_information: UserInformation,
  } = models;
  // Các cột của lượt đến cần cho màn duyệt gia hạn.
  const EXTENSION_ATTRIBUTES = ['visit_id', 'request_id', 'visit_number', 'visit_status', 'scheduled_start', 'scheduled_end',
    'extension_status', 'extension_requested_at', 'proposed_end', 'extension_reason', 'extension_decided_at', 'extension_decision_notes'];

  // Đơn: chỉ đọc (đổi trạng thái đi qua changeStatus); chỉ lấy cột cần cho duyệt, không lấy SĐT / địa chỉ.
  const requests = createBaseRepository(context, {
    model: 'service_request', idColumn: 'request_id',
    attributes: ['request_id', 'request_code', 'customer_id', 'request_type', 'request_status', 'original_request_id',
      'warranty_days', 'warranty_start_date', 'warranty_end_date'],
  });
  // Lượt đến: chỉ các cột của quyết định gia hạn (office-reviews.service.decideExtension).
  const visits = createBaseRepository(context, {
    model: 'repair_visit', idColumn: 'visit_id',
    writable: ['scheduled_end', 'extension_status', 'extension_decided_by', 'extension_decided_at', 'extension_decision_notes'],
  });

  return {
    // Thông tin đơn (kèm cột bảo hành); forUpdate = true thì khóa dòng.
    async findRequest(requestId, { forUpdate = false } = {}) {
      return requests.findById(requestId, { forUpdate });
    },

    // Đổi trạng thái đơn (kèm các cột fields nếu có) và ghi một dòng request_status_history.
    async changeStatus({ requestId, from, to, changedBy, reason, fields = {} }) {
      await Request.update({ ...fields, request_status: to }, { ...options, where: { request_id: requestId } });
      await History.create({ request_id: requestId, changed_by: changedBy, previous_status: from, new_status: to, reason }, { ...options });
    },

    // Lượt đến mới nhất của đơn (null nếu chưa có).
    async latestVisit(requestId) {
      return Visit.findOne({ ...options, where: { request_id: requestId }, order: [['visit_number', 'DESC']],
        attributes: ['visit_id', 'visit_status'], raw: true });
    },

    // Hủy mọi lượt đến còn SCHEDULED của đơn (khi từ chối bảo hành).
    async cancelScheduledVisits(requestId) {
      await Visit.update({ visit_status: 'CANCELLED' }, { ...options, where: { request_id: requestId, visit_status: 'SCHEDULED' } });
    },

    // Thợ CHÍNH của phân công mới nhất chưa bị hủy trong lượt đến (để báo khi văn phòng nghiệm thu); không có -> null.
    async technicianOfVisit(visitId) {
      const row = await Assignment.findOne({ ...options, where: { visit_id: visitId, assignment_role: 'LEAD', assignment_status: { [Op.ne]: 'CANCELLED' } },
        order: [['assignment_id', 'DESC']], attributes: ['technician_id'], raw: true });
      return row?.technician_id ?? null;
    },

    // Ghi kết quả văn phòng duyệt lượt sửa (repair_result_review).
    async insertResultReview(fields) {
      await ResultReview.create(fields, { ...options });
    },

    // Hàng chờ của văn phòng: đơn thuộc các trạng thái truyền vào, cập nhật lâu nhất trước (updated_at tăng dần).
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
    // Lượt đến của đơn đang có đề nghị gia hạn chờ duyệt (null nếu không có).
    async pendingExtensionVisit(requestId) {
      return Visit.findOne({ ...options, where: { request_id: requestId, extension_status: 'PENDING' },
        attributes: EXTENSION_ATTRIBUTES, raw: true });
    },

    // Phân công ACTIVE của thợ CHÍNH trong lượt đến (null nếu không có).
    async activeAssignmentOfVisit(visitId) {
      return Assignment.findOne({ ...options, where: { visit_id: visitId, assignment_role: 'LEAD', assignment_status: 'ACTIVE' },
        attributes: ['assignment_id', 'technician_id'], raw: true });
    },

    // Cập nhật các cột truyền vào của lượt đến.
    async updateVisit(visitId, fields) {
      await visits.update(visitId, fields, { reread: false });
    },

    // Ghi một dòng lịch sử đổi lịch.
    async insertScheduleChange(fields) {
      await ScheduleChange.create(fields, { ...options });
    },

    // Danh sách đề nghị gia hạn (statuses = null: mọi trạng thái); kèm đơn và thợ chính đang làm.
    async listExtensions(statuses, { limit, offset }) {
      const { rows, count } = await Visit.findAndCountAll({
        ...options,
        where: { extension_status: statuses ? { [Op.in]: statuses } : { [Op.ne]: null } },
        attributes: EXTENSION_ATTRIBUTES,
        include: [
          { model: Request, as: 'request', required: true, attributes: ['request_id', 'request_code', 'request_status'] },
          {
            model: Assignment, as: 'assignments', required: false, where: { assignment_role: 'LEAD', assignment_status: 'ACTIVE' },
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
