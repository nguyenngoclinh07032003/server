import { Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';

// Lượt tái khám: đóng lượt đến hiện tại, tạo lượt mới + phân công, đổi giờ / đổi thợ. Chỉ SQL qua ORM.
export function createFollowUpVisitsRepository(context) {
  const { models, options } = ormContext(context);
  const {
    service_request: Request, repair_visit: Visit, technician_assignment: Assignment, schedule_change_history: ScheduleChange,
  } = models;
  // Cột được ghi = đúng các trường service truyền khi xếp / đổi lịch tái khám.
  const visits = createBaseRepository(context, { model: 'repair_visit', idColumn: 'visit_id',
    writable: ['request_id', 'visit_number', 'visit_status', 'scheduled_start', 'scheduled_end', 'remaining_work'] });
  const assignments = createBaseRepository(context, { model: 'technician_assignment', idColumn: 'assignment_id',
    writable: ['visit_id', 'technician_id', 'assigned_by', 'assigned_at', 'assignment_source', 'assignment_status', 'notes',
      'completed_at', 'ended_at', 'end_reason'] });

  return {
    // Lấy thông tin cơ bản của đơn; forUpdate = true thì khóa dòng (chỉ có tác dụng khi đang trong transaction).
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

    // Kết thúc (ENDED + completed_at) mọi thợ phụ còn ACTIVE của lượt đến.
    async endSupportsOfVisit(visitId, at) {
      await Assignment.update(
        { assignment_status: 'ENDED', completed_at: at, end_reason: 'Hẹn tái khám' },
        { ...options, where: { visit_id: visitId, assignment_role: 'SUPPORT', assignment_status: 'ACTIVE' } },
      );
    },

    // Phân công ACTIVE của thợ CHÍNH trong một lượt đến (null nếu chưa giao thợ).
    activeAssignmentOfVisit(visitId) {
      return Assignment.findOne({
        ...options, where: { visit_id: visitId, assignment_role: 'LEAD', assignment_status: 'ACTIVE' }, raw: true,
        attributes: ['assignment_id', 'technician_id', 'travel_started_at'],
      });
    },

    // Cập nhật các cột truyền vào của một phân công.
    updateAssignment: assignments.update,

    // Tạo phân công mới, trả về object thường (có assignment_id).
    insertAssignment: assignments.insert,

    // Cập nhật các cột truyền vào của một lượt đến.
    updateVisit: visits.update,

    // Tạo lượt đến mới, trả về object thường (có visit_id).
    insertVisit: visits.insert,

    // Cập nhật các cột truyền vào của đơn.
    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },

    // Ghi một dòng lịch sử đổi lịch (schedule_change_history).
    async insertScheduleChange(fields) {
      await ScheduleChange.create(fields, { ...options });
    },
  };
}
