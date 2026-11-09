import { Op } from 'sequelize';
import { Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

const VOUCHER_FIELDS = [
  'voucher_id', 'voucher_source', 'voucher_code', 'code_prefix', 'label', 'discount_amount', 'discount_percent',
  'max_discount_amount', 'min_order_amount', 'point_cost', 'valid_days', 'valid_from', 'valid_to',
];

// Điểm, sổ điểm, mẫu voucher và ví voucher của khách. Mọi truy vấn của phân hệ điểm/voucher nằm ở đây.
export function createLoyaltyRepository(context) {
  const { models, options } = ormContext(context);
  const {
    customer: Customer,
    voucher: Voucher,
    customer_voucher: CustomerVoucher,
    loyalty_point_transaction: PointTxn,
  } = models;

  // Mẫu voucher còn hiệu lực tại thời điểm now.
  const activeWhere = (now) => ({
    is_active: true,
    [Op.and]: [
      { [Op.or]: [{ valid_from: null }, { valid_from: { [Op.lte]: now } }] },
      { [Op.or]: [{ valid_to: null }, { valid_to: { [Op.gt]: now } }] },
    ],
  });

  return {
    // forUpdate: khóa dòng khách để 2 lần đổi điểm song song không cùng trừ một số dư.
    findCustomerByUserId(userId, { forUpdate = false } = {}) {
      if (forUpdate && !options.transaction) throw new TypeError('Transaction required for row lock');
      return Customer.findOne({
        ...options,
        attributes: ['customer_id', 'points', 'lifetime_points'],
        where: { user_id: userId },
        ...(forUpdate ? { lock: Transaction.LOCK.UPDATE } : {}),
        raw: true,
      });
    },

    async listPointHistory(customerId, { page, limit }) {
      const { rows, count } = await PointTxn.findAndCountAll({
        ...options,
        attributes: ['point_transaction_id', 'reason_type', 'points_delta', 'title', 'request_id', 'customer_voucher_id', 'created_at'],
        where: { customer_id: customerId },
        order: [['created_at', 'DESC'], ['point_transaction_id', 'DESC']],
        limit, offset: (page - 1) * limit, raw: true,
      });
      return { rows, count };
    },

    listActiveVouchers(sources, now = new Date()) {
      return Voucher.findAll({
        ...options,
        attributes: VOUCHER_FIELDS,
        where: { voucher_source: { [Op.in]: sources }, ...activeWhere(now) },
        order: [['point_cost', 'ASC'], ['voucher_id', 'ASC']],
        raw: true,
      });
    },

    findActiveRedeemTemplate(voucherId, now = new Date()) {
      return Voucher.findOne({
        ...options,
        attributes: VOUCHER_FIELDS,
        where: { voucher_id: voucherId, voucher_source: 'REDEEM', ...activeWhere(now) },
        raw: true,
      });
    },

    // Ví voucher: chỉ của đúng khách (chống IDOR), kèm thông tin mẫu.
    async listWallet(customerId, status) {
      const rows = await CustomerVoucher.findAll({
        ...options,
        attributes: ['customer_voucher_id', 'voucher_code', 'voucher_status', 'issued_at', 'expires_at', 'used_at', 'source_request_id', 'used_request_id'],
        where: { customer_id: customerId, ...(status ? { voucher_status: status } : {}) },
        include: [{ model: Voucher, as: 'voucher', attributes: VOUCHER_FIELDS, required: true }],
        order: [['issued_at', 'DESC'], ['customer_voucher_id', 'DESC']],
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    async walletCodeExists(code) {
      return (await CustomerVoucher.count({ ...options, where: { voucher_code: code } })) > 0;
    },

    async insertWalletVoucher(fields) {
      const row = await CustomerVoucher.create(fields, { ...options });
      return row.get({ plain: true });
    },

    // Trigger trg_apply_point_transaction cập nhật customer.points / lifetime_points.
    async insertPointTransaction(fields) {
      const row = await PointTxn.create(fields, { ...options });
      return row.get({ plain: true });
    },
  };
}
