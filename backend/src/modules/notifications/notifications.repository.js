import { Op, QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';

// Các cột của bảng notification được đọc ra cho app (mã, loại, tiêu đề, nội dung, biểu tượng, đơn, đã đọc, thời gian tạo/đọc).
const FIELDS = ['notification_id', 'notification_type', 'title', 'body', 'icon', 'request_id', 'is_read', 'created_at', 'read_at'];

// Bảng notification (thông báo trong app) và truy vấn người nhận theo đơn.
// context: transaction của thao tác nghiệp vụ (để thông báo ghi cùng giao dịch) hoặc để trống khi chỉ đọc.
export function createNotificationsRepository(context) {
  const { models, database, options } = ormContext(context);
  const {
    notification: Notification,
    service_request: ServiceRequest,
    customer: Customer,
    repair_visit: RepairVisit,
    technician_assignment: Assignment,
  } = models;
  const notifications = createBaseRepository(context, { model: 'notification', idColumn: 'notification_id' });

  // Mọi visit_id (lượt đến) của một đơn.
  const visitIdsOf = async (requestId) => (await RepairVisit.findAll({
    ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true,
  })).map((v) => v.visit_id);
  // Phân công ACTIVE thuộc các lượt đến đã cho.
  const activeAssignments = (visitIds) => Assignment.findAll({
    ...options, attributes: ['technician_id'], where: { visit_id: { [Op.in]: visitIds }, assignment_status: 'ACTIVE' }, raw: true,
  });
  // Lấy technician_id dạng chuỗi, bỏ trùng.
  const technicianIds = (rows) => [...new Set(rows.map((r) => String(r.technician_id)))];

  return {
    // Ghi nhiều thông báo một lần; mảng rỗng thì bỏ qua.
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
      const visitIds = await visitIdsOf(requestId);
      return visitIds.length ? technicianIds(await activeAssignments(visitIds)) : [];
    },

    // Thợ cần biết tiền của đơn: thợ đang phân công (ACTIVE) + thợ CHÍNH vừa nộp biên bản hoàn thành (phân công đã ENDED,
    // có completed_at). Sau khi nộp biên bản thợ không còn ACTIVE nhưng vẫn chờ khách trả tiền / xác nhận tiền mặt.
    async paymentTechnicianIdsOfRequest(requestId) {
      const visitIds = await visitIdsOf(requestId);
      if (!visitIds.length) return [];
      const lastCompleted = await Assignment.findOne({
        ...options,
        attributes: ['technician_id'],
        where: { visit_id: { [Op.in]: visitIds }, assignment_role: 'LEAD', completed_at: { [Op.ne]: null } },
        order: [['completed_at', 'DESC']],
        raw: true,
      });
      return technicianIds([...await activeAssignments(visitIds), ...(lastCompleted ? [lastCompleted] : [])]);
    },

    // Tài khoản ACTIVE đang giữ một role (thông báo đổi quyền của role).
    async activeUserIdsByRole(roleId) {
      const rows = await database.query(
        `SELECT user_id FROM hrmss.user_account WHERE role_id = $1 AND account_status = 'ACTIVE'`,
        { ...options, bind: [roleId], type: QueryTypes.SELECT });
      return rows.map((r) => String(r.user_id));
    },

    // Tài khoản ACTIVE có một mã quyền qua role (vd request.manage = văn phòng, attendance.review = người duyệt công).
    async activeUserIdsWithPermission(permissionCode) {
      const rows = await database.query(
        `SELECT DISTINCT u.user_id FROM hrmss.user_account u
           JOIN hrmss.role_permission rp ON rp.role_id = u.role_id
           JOIN hrmss.permission p ON p.permission_id = rp.permission_id AND p.permission_code = $1
          WHERE u.account_status = 'ACTIVE'`,
        { ...options, bind: [permissionCode], type: QueryTypes.SELECT });
      return rows.map((r) => String(r.user_id));
    },

    // Hộp thông báo của một người, mới nhất trước, có phân trang; unreadOnly = chỉ thông báo chưa đọc.
    async list({ recipientId, unreadOnly, page, limit }) {
      const where = { recipient_id: recipientId, ...(unreadOnly ? { is_read: false } : {}) };
      return notifications.findPage({
        attributes: FIELDS, where,
        order: [['created_at', 'DESC'], ['notification_id', 'DESC']],
        page, limit, raw: true,
      });
    },

    // Số thông báo chưa đọc của một người.
    countUnread(recipientId) {
      return Notification.count({ ...options, where: { recipient_id: recipientId, is_read: false } });
    },

    // Chỉ đánh dấu thông báo của chính người nhận (chống IDOR).
    // Trả 1 nếu thông báo thuộc người này (kể cả khi đã đọc từ trước, giữ nguyên read_at cũ), 0 nếu không có.
    async markRead(notificationId, recipientId) {
      const exists = await Notification.count({ ...options, where: { notification_id: notificationId, recipient_id: recipientId } });
      if (!exists) return 0;
      await Notification.update(
        { is_read: true, read_at: new Date() },
        { ...options, where: { notification_id: notificationId, recipient_id: recipientId, is_read: false } },
      );
      return 1;
    },

    // Đánh dấu đã đọc mọi thông báo chưa đọc của người nhận; trả số dòng đã cập nhật.
    async markAllRead(recipientId) {
      const [count] = await Notification.update(
        { is_read: true, read_at: new Date() },
        { ...options, where: { recipient_id: recipientId, is_read: false } },
      );
      return count;
    },

    // Xóa một thông báo chỉ khi thuộc người nhận đang đăng nhập.
    async deleteOne(notificationId, recipientId) {
      const count = await Notification.destroy({
        ...options, where: { notification_id: notificationId, recipient_id: recipientId },
      });
      return count;
    },

    // Xóa thông báo đã đọc hoặc toàn bộ thông báo của riêng người nhận.
    async deleteMany(recipientId, { readOnly = false } = {}) {
      return Notification.destroy({
        ...options,
        where: { recipient_id: recipientId, ...(readOnly ? { is_read: true } : {}) },
      });
    },
  };
}
