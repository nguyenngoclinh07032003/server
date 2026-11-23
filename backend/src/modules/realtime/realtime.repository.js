// Op: toán tử lọc của Sequelize (Op.ne = khác, Op.in = nằm trong danh sách).
import { Op } from 'sequelize';
// ormContext: trả về các model (bảng) và options có gắn transaction nếu có.
import { ormContext } from '../../db/orm-context.js';
// AWAITING_PAYMENT_STATUSES: các trạng thái đơn đang chờ thanh toán (PENDING_PAYMENT, PARTIALLY_PAID_RECEIVABLE, PENDING_REVIEW).
import { AWAITING_PAYMENT_STATUSES } from '../billing/billing.service.js';

// Truy vấn phục vụ kênh realtime: quyền nghe phòng của đơn.
export function createRealtimeRepository(context) {
  // models: các bảng; options: chứa transaction (nếu có).
  const { models, options } = ormContext(context);
  // Lấy model đơn, khách, phân công thợ, lần đến và đặt tên ngắn.
  const { service_request: Request, customer: Customer, technician_assignment: Assignment, repair_visit: Visit } = models;

  // Trả về các hàm truy vấn.
  return {
    // Được nghe phòng của đơn: khách sở hữu đơn, thợ đang được phân công (ACTIVE), hoặc thợ đã nộp biên bản
    // hoàn thành (completed_at) khi đơn còn chờ thanh toán — để màn chờ thanh toán của thợ nhận được tiền về.
    async canAccessRequest(userId, requestId) {
      // owned: số đơn có mã này mà khách của đơn là tài khoản userId (0 hoặc 1).
      const owned = await Request.count({
        // Gắn transaction (nếu có).
        ...options,
        // Đúng đơn cần kiểm tra.
        where: { request_id: requestId },
        // Nối sang khách và bắt buộc user_id của khách trùng người đang hỏi.
        include: [{ model: Customer, as: 'customer', attributes: [], required: true, where: { user_id: userId } }],
      });
      // Là khách sở hữu đơn -> được nghe.
      if (owned > 0) return true;
      // assigned: số phân công ACTIVE của thợ userId thuộc một lần đến của đơn này.
      const assigned = await Assignment.count({
        // Gắn transaction (nếu có).
        ...options,
        // Đúng thợ và phân công còn ACTIVE.
        where: { technician_id: userId, assignment_status: 'ACTIVE' },
        // Nối sang lần đến và bắt buộc lần đến thuộc đơn requestId.
        include: [{ model: Visit, as: 'visit', attributes: [], required: true, where: { request_id: requestId } }],
      });
      // Thợ đang làm đơn -> được nghe.
      if (assigned > 0) return true;
      // completedAwaitingPayment: thợ đã hoàn thành một lần đến của đơn và đơn đang chờ thanh toán.
      const completedAwaitingPayment = await Assignment.count({
        // Gắn transaction (nếu có).
        ...options,
        // Đúng thợ và đã có thời điểm hoàn thành.
        where: { technician_id: userId, completed_at: { [Op.ne]: null } },
        // Nối sang lần đến của đơn requestId...
        include: [{
          // ...lần đến phải thuộc đơn này.
          model: Visit, as: 'visit', attributes: [], required: true, where: { request_id: requestId },
          // ...và nối tiếp sang đơn để kiểm tra trạng thái.
          include: [{
            // Bắt buộc có đơn đi kèm.
            model: Request, as: 'request', attributes: [], required: true,
            // Đơn phải đang ở một trong các trạng thái chờ thanh toán.
            where: { request_status: { [Op.in]: AWAITING_PAYMENT_STATUSES } },
          }],
        }],
      });
      // Có ít nhất một dòng -> được nghe; không thì không có quyền.
      return completedAwaitingPayment > 0;
    },
  };
}
