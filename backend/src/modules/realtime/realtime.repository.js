import { Op } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { AWAITING_PAYMENT_STATUSES } from '../billing/billing.service.js';

// Truy vấn phục vụ kênh realtime: quyền nghe phòng của đơn.
export function createRealtimeRepository(context) {
  const { models, options } = ormContext(context);
  const { service_request: Request, customer: Customer, technician_assignment: Assignment, repair_visit: Visit } = models;

  return {
    // Trả true/false. Được nghe phòng của đơn: khách sở hữu đơn, thợ đang được phân công (ACTIVE), hoặc thợ đã nộp biên bản
    // hoàn thành (completed_at) khi đơn còn chờ thanh toán — để màn chờ thanh toán của thợ nhận được tiền về.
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
      if (assigned > 0) return true;
      const completedAwaitingPayment = await Assignment.count({
        ...options,
        where: { technician_id: userId, completed_at: { [Op.ne]: null } },
        include: [{
          model: Visit, as: 'visit', attributes: [], required: true, where: { request_id: requestId },
          include: [{
            model: Request, as: 'request', attributes: [], required: true,
            where: { request_status: { [Op.in]: AWAITING_PAYMENT_STATUSES } },
          }],
        }],
      });
      return completedAwaitingPayment > 0;
    },
  };
}
