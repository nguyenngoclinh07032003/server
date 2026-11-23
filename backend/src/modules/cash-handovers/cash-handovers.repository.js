import { Op } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';

// Khoản tiền đang nằm trong đợt bàn giao còn hiệu lực (chờ xác nhận / đã xác nhận) thì không nộp lại được.
const ACTIVE_HANDOVER_STATUSES = Object.freeze(['SUBMITTED', 'CONFIRMED']);

// Bàn giao tiền mặt thợ thu về văn phòng (collection_handover, collection_handover_item). Chỉ SQL qua ORM.
export function createCashHandoversRepository(context) {
  const { models, options, database } = ormContext(context);
  const {
    payment: Payment, service_request: Request, collection_handover: Handover, collection_handover_item: Item,
    user_account: UserAccount, user_information: UserInformation,
  } = models;
  const handovers = createBaseRepository(context, { model: 'collection_handover', idColumn: 'handover_id',
    writable: ['technician_id', 'confirmed_by', 'submitted_at', 'confirmed_at', 'handover_status', 'notes'] });

  // Subquery: payment_id đã nằm trong đợt SUBMITTED/CONFIRMED (dùng cho NOT IN).
  const inActiveHandover = database.literal(`(SELECT i.payment_id FROM hrmss.collection_handover_item i
    JOIN hrmss.collection_handover h ON h.handover_id = i.handover_id
    WHERE h.handover_status IN ('SUBMITTED', 'CONFIRMED'))`);

  const detailInclude = [
    {
      model: UserAccount, as: 'technician', required: false, attributes: ['user_id', 'username'],
      include: [{ model: UserInformation, as: 'profile', required: false, attributes: ['full_name'] }],
    },
    {
      model: Item, as: 'items', required: false, attributes: ['payment_id'],
      include: [{
        model: Payment, as: 'payment', required: false, attributes: ['payment_id', 'request_id', 'amount', 'paid_at'],
        include: [{ model: Request, as: 'request', required: false, attributes: ['request_code'] }],
      }],
    },
  ];

  return {
    // Tiền mặt thợ đã xác nhận nhận (CASH, CONFIRMED, received_by = thợ) chưa nằm trong đợt bàn giao còn hiệu lực.
    async listUnhandedCash(technicianId) {
      const rows = await Payment.findAll({
        ...options,
        where: {
          received_by: technicianId, payment_method: 'CASH', payment_status: 'CONFIRMED',
          payment_id: { [Op.notIn]: inActiveHandover },
        },
        attributes: ['payment_id', 'request_id', 'amount', 'paid_at'],
        include: [{ model: Request, as: 'request', required: false, attributes: ['request_code'] }],
        order: [['paid_at', 'ASC'], ['payment_id', 'ASC']],
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    // Khóa các khoản tiền sắp nộp (không include để FOR UPDATE hợp lệ).
    async lockPayments(paymentIds) {
      return Payment.findAll({
        ...options, where: { payment_id: { [Op.in]: paymentIds } }, raw: true, lock: true,
        attributes: ['payment_id', 'request_id', 'amount', 'payment_method', 'payment_status', 'received_by'],
      });
    },

    // Dòng bàn giao hiện có của các khoản tiền, kèm trạng thái đợt bàn giao.
    async itemsOfPayments(paymentIds) {
      const rows = await Item.findAll({
        ...options, where: { payment_id: { [Op.in]: paymentIds } }, attributes: ['handover_id', 'payment_id'],
        include: [{ model: Handover, as: 'handover', required: true, attributes: ['handover_status'] }],
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    // Gỡ khoản tiền khỏi đợt đã bị từ chối để nộp lại trong đợt mới (payment_id là UNIQUE trong bảng item).
    async releaseItems(rows) {
      for (const { handover_id: handoverId, payment_id: paymentId } of rows) {
        await Item.destroy({ ...options, where: { handover_id: handoverId, payment_id: paymentId } });
      }
    },

    // Tạo đợt bàn giao rồi thêm các dòng item cho từng khoản tiền.
    // Lưu ý: hai lệnh ghi liên tiếp, phải gọi trong transaction.
    async insertHandover(fields, paymentIds) {
      const handover = await handovers.insert(fields);
      await Item.bulkCreate(paymentIds.map((paymentId) => ({ handover_id: handover.handover_id, payment_id: paymentId })), { ...options });
      return handover;
    },

    // Lấy một đợt bàn giao (không kèm chi tiết); forUpdate = khóa dòng. Không có -> null.
    findHandover(handoverId, { forUpdate = false } = {}) {
      return handovers.findById(handoverId, { forUpdate });
    },

    // Cập nhật trạng thái / ghi chú của đợt bàn giao.
    updateHandover: handovers.update,

    // Đợt bàn giao kèm thợ và các khoản tiền (mã đơn); không có -> null.
    async findHandoverDetail(handoverId) {
      const row = await Handover.findOne({ ...options, where: { handover_id: handoverId }, include: detailInclude });
      return row ? row.get({ plain: true }) : null;
    },

    // Danh sách đợt bàn giao có phân trang, lọc theo thợ / trạng thái, mới nhất trước.
    async listHandovers({ technicianId, status, limit, offset }) {
      const where = {};
      if (technicianId) where.technician_id = technicianId;
      if (status) where.handover_status = status;
      const { rows, count } = await Handover.findAndCountAll({
        ...options, where, include: detailInclude, distinct: true,
        order: [['submitted_at', 'DESC'], ['handover_id', 'DESC']], limit, offset,
      });
      return { rows: rows.map((r) => r.get({ plain: true })), count };
    },
  };
}

export { ACTIVE_HANDOVER_STATUSES };
