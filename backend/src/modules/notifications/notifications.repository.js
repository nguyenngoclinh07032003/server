import { Op } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

const FIELDS = ['notification_id', 'notification_type', 'title', 'body', 'icon', 'request_id', 'is_read', 'created_at', 'read_at'];

// Bảng notification (thông báo trong app) và truy vấn người nhận theo đơn.
export function createNotificationsRepository(context) {
  const { models, options } = ormContext(context);
  const {
    notification: Notification,
    service_request: ServiceRequest,
    customer: Customer,
    repair_visit: RepairVisit,
    technician_assignment: Assignment,
  } = models;

  return {
    async insertMany(rows) {
      if (rows.length) await Notification.bulkCreate(rows, { ...options });
    },

    // Tài khoản của khách sở hữu đơn (khách gọi hotline có thể chưa có tài khoản -> null).
    async customerUserIdOfRequest(requestId) {
      const row = await ServiceRequest.findOne({
        ...options,
        attributes: ['request_id'],
        where: { request_id: requestId },
        include: [{ model: Customer, as: 'customer', attributes: ['user_id'], required: true }],
        raw: true,
        nest: true,
      });
      return row?.customer?.user_id ?? null;
    },

    // Thợ đang được phân công (ACTIVE) cho đơn.
    async activeTechnicianIdsOfRequest(requestId) {
      const visits = await RepairVisit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
      if (!visits.length) return [];
      const rows = await Assignment.findAll({
        ...options,
        attributes: ['technician_id'],
        where: { visit_id: { [Op.in]: visits.map((v) => v.visit_id) }, assignment_status: 'ACTIVE' },
        raw: true,
      });
      return [...new Set(rows.map((r) => String(r.technician_id)))];
    },

    // Thợ cần biết tiền của đơn: thợ đang phân công (ACTIVE) + thợ vừa nộp biên bản hoàn thành (phân công đã ENDED,
    // có completed_at). Sau khi nộp biên bản thợ không còn ACTIVE nhưng vẫn chờ khách trả tiền / xác nhận tiền mặt.
    async paymentTechnicianIdsOfRequest(requestId) {
      const visits = await RepairVisit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
      if (!visits.length) return [];
      const visitIds = visits.map((v) => v.visit_id);
      const active = await Assignment.findAll({
        ...options,
        attributes: ['technician_id'],
        where: { visit_id: { [Op.in]: visitIds }, assignment_status: 'ACTIVE' },
        raw: true,
      });
      const lastCompleted = await Assignment.findOne({
        ...options,
        attributes: ['technician_id'],
        where: { visit_id: { [Op.in]: visitIds }, completed_at: { [Op.ne]: null } },
        order: [['completed_at', 'DESC']],
        raw: true,
      });
      return [...new Set([...active, ...(lastCompleted ? [lastCompleted] : [])].map((r) => String(r.technician_id)))];
    },

    async list({ recipientId, unreadOnly, page, limit }) {
      const where = { recipient_id: recipientId, ...(unreadOnly ? { is_read: false } : {}) };
      const { rows, count } = await Notification.findAndCountAll({
        ...options, attributes: FIELDS, where,
        order: [['created_at', 'DESC'], ['notification_id', 'DESC']],
        limit, offset: (page - 1) * limit, raw: true,
      });
      return { rows, count };
    },

    countUnread(recipientId) {
      return Notification.count({ ...options, where: { recipient_id: recipientId, is_read: false } });
    },

    // Chỉ đánh dấu thông báo của chính người nhận (chống IDOR). Trả số dòng đã cập nhật.
    async markRead(notificationId, recipientId) {
      const exists = await Notification.count({ ...options, where: { notification_id: notificationId, recipient_id: recipientId } });
      if (!exists) return 0;
      await Notification.update(
        { is_read: true, read_at: new Date() },
        { ...options, where: { notification_id: notificationId, recipient_id: recipientId, is_read: false } },
      );
      return 1;
    },

    async markAllRead(recipientId) {
      const [count] = await Notification.update(
        { is_read: true, read_at: new Date() },
        { ...options, where: { recipient_id: recipientId, is_read: false } },
      );
      return count;
    },
  };
}
