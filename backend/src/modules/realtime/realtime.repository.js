import { ormContext } from '../../db/orm-context.js';

// Truy vấn phục vụ kênh realtime: quyền nghe phòng của đơn.
export function createRealtimeRepository(context) {
  const { models, options } = ormContext(context);
  const { service_request: Request, customer: Customer, technician_assignment: Assignment, repair_visit: Visit } = models;

  return {
    // Chỉ khách sở hữu đơn hoặc thợ đang được phân công (ACTIVE) mới được nghe phòng của đơn.
    async canAccessRequest(userId, requestId) {
      const owned = await Request.count({
        ...options,
        where: { request_id: requestId },
        include: [{ model: Customer, as: 'customer', attributes: [], required: true, where: { user_id: userId } }],
      });
      if (owned > 0) return true;
      const assigned = await Assignment.count({
        ...options,
        where: { technician_id: userId, assignment_status: 'ACTIVE' },
        include: [{ model: Visit, as: 'visit', attributes: [], required: true, where: { request_id: requestId } }],
      });
      return assigned > 0;
    },
  };
}
