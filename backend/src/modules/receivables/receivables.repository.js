import { Op, Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { likePattern } from '../../shared/utils/sql-like.js';

const REQUEST_COLUMNS = ['request_id', 'request_code', 'request_type', 'request_status', 'customer_id',
  'contact_name_snapshot', 'contact_phone_snapshot', 'payment_due_date', 'updated_at'];

// Công nợ: đọc đơn đang chờ thanh toán, ghi nhật ký nhắc nợ và hạn trả. Chỉ SQL qua ORM, không có nghiệp vụ.
export function createReceivablesRepository(context) {
  const { models, options } = ormContext(context);
  const {
    service_request: Request, customer: Customer, receivable_follow_up: FollowUp, user_information: UserInfo,
  } = models;
  const customerInclude = { model: Customer, as: 'customer', required: false, attributes: ['customer_id', 'customer_name', 'user_id'] };

  return {
    // Đơn ở các trạng thái chờ thanh toán (số còn nợ do service tính qua billing), lọc theo mã đơn / tên / SĐT.
    listRequests({ statuses, search }) {
      const where = { request_status: { [Op.in]: statuses } };
      if (search) {
        const pattern = likePattern(search);
        where[Op.or] = ['request_code', 'contact_name_snapshot', 'contact_phone_snapshot', '$customer.customer_name$']
          .map((column) => ({ [column]: { [Op.iLike]: pattern } }));
      }
      return Request.findAll({
        ...options, where, attributes: REQUEST_COLUMNS, include: [customerInclude],
        order: [['request_id', 'ASC']], raw: true, nest: true,
      });
    },

    findRequest(requestId, { forUpdate = false } = {}) {
      return Request.findOne({
        ...options, where: { request_id: requestId }, attributes: REQUEST_COLUMNS,
        include: forUpdate ? [] : [customerInclude], raw: true, nest: true,
        ...(forUpdate && options.transaction ? { lock: Transaction.LOCK.UPDATE } : {}),
      });
    },

    // Lần nhắc nợ mới nhất của từng đơn (một truy vấn cho cả trang).
    async latestFollowUps(requestIds) {
      if (!requestIds.length) return [];
      const rows = await FollowUp.findAll({
        ...options, where: { request_id: { [Op.in]: requestIds } }, raw: true,
        attributes: ['request_id', 'follow_up_at', 'collection_outcome', 'promised_payment_date'],
        order: [['follow_up_at', 'DESC'], ['follow_up_id', 'DESC']],
      });
      // Đã sắp mới nhất trước: giữ dòng đầu tiên của mỗi đơn.
      const latest = new Map();
      for (const r of rows) if (!latest.has(String(r.request_id))) latest.set(String(r.request_id), r);
      return [...latest.values()];
    },

    listFollowUps(requestId) {
      return FollowUp.findAll({
        ...options, where: { request_id: requestId }, raw: true,
        order: [['follow_up_at', 'DESC'], ['follow_up_id', 'DESC']],
      });
    },

    async userNames(userIds) {
      if (!userIds.length) return [];
      return UserInfo.findAll({ ...options, where: { user_id: { [Op.in]: userIds } }, attributes: ['user_id', 'full_name'], raw: true });
    },

    async insertFollowUp(fields) {
      const created = await FollowUp.create(fields, { ...options });
      return created.get({ plain: true });
    },

    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },
  };
}
