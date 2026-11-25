import { Op } from 'sequelize';
import { Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';

// Danh sách cột của bảng voucher được phép đọc ra (chỉ lấy cột cần dùng, không lấy toàn bộ bảng).
const VOUCHER_FIELDS = [
  'voucher_id', 'voucher_source', 'voucher_code', 'code_prefix', 'label', 'discount_amount', 'discount_percent',
  'max_discount_amount', 'min_order_amount', 'point_cost', 'valid_days', 'valid_from', 'valid_to',
];

// Điểm, sổ điểm, mẫu voucher và ví voucher của khách. Mọi truy vấn của phân hệ điểm/voucher nằm ở đây.
// context: transaction do service mở (đổi điểm) hoặc để trống khi chỉ đọc dữ liệu.
export function createLoyaltyRepository(context) {
  const { models, options } = ormContext(context);
  const {
    customer: Customer,
    voucher: Voucher,
    customer_voucher: CustomerVoucher,
    loyalty_point_transaction: PointTxn,
  } = models;
  // Sổ điểm: chỉ đọc qua base (ghi đi qua insertPointTransaction, có trigger cộng điểm).
  const pointHistory = createBaseRepository(context, { model: 'loyalty_point_transaction', idColumn: 'point_transaction_id' });
  // Ví voucher: chỉ đọc qua base (kiểm mã trùng); ghi vẫn qua insertWalletVoucher.
  const wallet = createBaseRepository(context, { model: 'customer_voucher', idColumn: 'customer_voucher_id' });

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

    // Sổ điểm của khách (mới nhất trước), có phân trang.
    async listPointHistory(customerId, { page, limit }) {
      return pointHistory.findPage({
        attributes: ['point_transaction_id', 'reason_type', 'points_delta', 'title', 'request_id', 'customer_voucher_id', 'created_at'],
        where: { customer_id: customerId },
        order: [['created_at', 'DESC'], ['point_transaction_id', 'DESC']],
        page, limit, raw: true,
      });
    },

    // Mẫu voucher đang hiệu lực thuộc các nguồn (PUBLIC, REDEEM...), xếp theo số điểm cần đổi tăng dần.
    listActiveVouchers(sources, now = new Date()) {
      return Voucher.findAll({
        ...options,
        attributes: VOUCHER_FIELDS,
        where: { voucher_source: { [Op.in]: sources }, ...activeWhere(now) },
        order: [['point_cost', 'ASC'], ['voucher_id', 'ASC']],
        raw: true,
      });
    },

    // Mẫu đổi điểm (REDEEM) còn hiệu lực theo ID; null nếu không có / hết hạn / đã tắt.
    findActiveRedeemTemplate(voucherId, now = new Date()) {
      return Voucher.findOne({
        ...options,
        attributes: VOUCHER_FIELDS,
        where: { voucher_id: voucherId, voucher_source: 'REDEEM', ...activeWhere(now) },
        raw: true,
      });
    },

    // Ví voucher: chỉ của đúng khách (chống IDOR), kèm thông tin mẫu; status null = lấy mọi trạng thái.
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

    // Mã voucher trong ví đã có ai dùng chưa (để sinh mã không trùng).
    async walletCodeExists(code) {
      return wallet.exists({ voucher_code: code });
    },

    // Thêm voucher vào ví khách, trả object thuần.
    async insertWalletVoucher(fields) {
      const row = await CustomerVoucher.create(fields, { ...options });
      return row.get({ plain: true });
    },

    // Ghi một dòng sổ điểm (cộng/trừ điểm).
    // Trigger trg_apply_point_transaction cập nhật customer.points / lifetime_points.
    async insertPointTransaction(fields) {
      const row = await PointTxn.create(fields, { ...options });
      return row.get({ plain: true });
    },
  };
}
