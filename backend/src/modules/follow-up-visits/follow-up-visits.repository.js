import { Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Lượt tái khám: đóng lượt đến hiện tại, tạo lượt mới + phân công, đổi giờ / đổi thợ. Chỉ SQL qua ORM.
export function createFollowUpVisitsRepository(context) {
  const { models, options } = ormContext(context);
  const {
    service_request: Request, repair_visit: Visit, technician_assignment: Assignment, schedule_change_history: ScheduleChange,
  } = models;

  return {
    findRequest(requestId, { forUpdate = false } = {}) {
      return Request.findOne({
        ...options, where: { request_id: requestId }, raw: true,
        attributes: ['request_id', 'request_code', 'request_status', 'preferred_time', 'preferred_time_end'],
        ...(forUpdate && options.transaction ? { lock: Transaction.LOCK.UPDATE } : {}),
      });
    },

    // Lượt đến mới nhất của đơn.
    latestVisit(requestId) {
      return Visit.findOne({
        ...options, where: { request_id: requestId }, order: [['visit_number', 'DESC']], raw: true,
        attributes: ['visit_id', 'visit_number', 'visit_status', 'scheduled_start', 'scheduled_end',
          'follow_up_reason', 'remaining_work', 'extension_status'],
      });
    },

    activeAssignmentOfVisit(visitId) {
      return Assignment.findOne({
        ...options, where: { visit_id: visitId, assignment_status: 'ACTIVE' }, raw: true,
        attributes: ['assignment_id', 'technician_id', 'travel_started_at'],
      });
    },

    async updateAssignment(assignmentId, fields) {
      await Assignment.update(fields, { ...options, where: { assignment_id: assignmentId } });
    },

    async insertAssignment(fields) {
      const created = await Assignment.create(fields, { ...options });
      return created.get({ plain: true });
    },

    async updateVisit(visitId, fields) {
      await Visit.update(fields, { ...options, where: { visit_id: visitId } });
    },

    async insertVisit(fields) {
      const created = await Visit.create(fields, { ...options });
      return created.get({ plain: true });
    },

    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },

    async insertScheduleChange(fields) {
      await ScheduleChange.create(fields, { ...options });
    },
  };
}
