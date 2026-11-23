// Op: bộ toán tử của Sequelize (Op.and, Op.or, Op.lte, Op.gt, Op.in) để viết điều kiện lọc mà không phải nối chuỗi SQL.
import { Op } from 'sequelize';
// Transaction: lấy hằng Transaction.LOCK.UPDATE để khóa dòng dữ liệu (SELECT ... FOR UPDATE) khi đổi điểm.
import { Transaction } from 'sequelize';
// ormContext: trả về các model (bảng) và options có gắn sẵn transaction nếu service truyền vào.
import { ormContext } from '../../db/orm-context.js';

// Danh sách cột của bảng voucher được phép đọc ra (chỉ lấy cột cần dùng, không lấy toàn bộ bảng).
const VOUCHER_FIELDS = [
  // Mã mẫu, nguồn voucher (PUBLIC/REDEEM...), mã công khai, tiền tố mã ví, tên hiển thị, số tiền giảm, phần trăm giảm.
  'voucher_id', 'voucher_source', 'voucher_code', 'code_prefix', 'label', 'discount_amount', 'discount_percent',
  // Mức giảm tối đa, đơn tối thiểu, số điểm phải đổi, số ngày dùng được sau khi đổi, khoảng thời gian mẫu còn hiệu lực.
  'max_discount_amount', 'min_order_amount', 'point_cost', 'valid_days', 'valid_from', 'valid_to',
];

// Điểm, sổ điểm, mẫu voucher và ví voucher của khách. Mọi truy vấn của phân hệ điểm/voucher nằm ở đây.
// context: transaction do service mở (đổi điểm) hoặc để trống khi chỉ đọc dữ liệu.
export function createLoyaltyRepository(context) {
  // models: các bảng dạng model; options: chứa transaction để mọi truy vấn chạy chung một giao dịch.
  const { models, options } = ormContext(context);
  // Lấy ra 4 model cần dùng và đặt tên ngắn gọn cho dễ đọc.
  const {
    // Bảng customer: hồ sơ khách, giữ số dư điểm (points) và điểm tích lũy trọn đời (lifetime_points).
    customer: Customer,
    // Bảng voucher: các mẫu voucher (mã công khai hoặc mẫu đổi điểm).
    voucher: Voucher,
    // Bảng customer_voucher: ví voucher, mỗi dòng là một mã riêng đã phát cho một khách.
    customer_voucher: CustomerVoucher,
    // Bảng loyalty_point_transaction: sổ điểm, mỗi dòng là một lần cộng/trừ điểm.
    loyalty_point_transaction: PointTxn,
  } = models;

  // Mẫu voucher còn hiệu lực tại thời điểm now.
  // Hàm này trả về điều kiện lọc để dùng lại ở nhiều truy vấn bên dưới.
  const activeWhere = (now) => ({
    // Mẫu phải đang bật (văn phòng chưa tắt).
    is_active: true,
    // Đồng thời thỏa cả hai điều kiện thời gian bên dưới.
    [Op.and]: [
      // Ngày bắt đầu: để trống (áp dụng ngay) hoặc đã tới (valid_from <= now).
      { [Op.or]: [{ valid_from: null }, { valid_from: { [Op.lte]: now } }] },
      // Ngày kết thúc: để trống (không hết hạn) hoặc chưa tới (valid_to > now).
      { [Op.or]: [{ valid_to: null }, { valid_to: { [Op.gt]: now } }] },
    ],
  });

  // Trả về các hàm truy vấn để service gọi.
  return {
    // forUpdate: khóa dòng khách để 2 lần đổi điểm song song không cùng trừ một số dư.
    // userId: id tài khoản đăng nhập; tìm khách theo user_id chứ không tin id khách do app gửi lên.
    findCustomerByUserId(userId, { forUpdate = false } = {}) {
      // Khóa dòng chỉ có tác dụng bên trong transaction; gọi sai cách là lỗi lập trình nên báo ngay.
      if (forUpdate && !options.transaction) throw new TypeError('Transaction required for row lock');
      // Tìm đúng một khách gắn với tài khoản này.
      return Customer.findOne({
        // Gắn transaction (nếu có) vào truy vấn.
        ...options,
        // Chỉ lấy mã khách, số dư điểm và điểm trọn đời.
        attributes: ['customer_id', 'points', 'lifetime_points'],
        // Lọc theo tài khoản đang đăng nhập.
        where: { user_id: userId },
        // Khi forUpdate thì thêm khóa dòng (FOR UPDATE); không thì không khóa.
        ...(forUpdate ? { lock: Transaction.LOCK.UPDATE } : {}),
        // raw: trả object thường thay vì đối tượng Sequelize cho nhẹ.
        raw: true,
      });
    },

    // Sổ điểm của khách (lịch sử cộng/trừ điểm), có phân trang.
    async listPointHistory(customerId, { page, limit }) {
      // findAndCountAll: vừa lấy các dòng của trang hiện tại vừa đếm tổng số dòng để tính số trang.
      const { rows, count } = await PointTxn.findAndCountAll({
        // Gắn transaction (nếu có).
        ...options,
        // Các cột app cần: mã giao dịch, lý do, số điểm +/-, tiêu đề, đơn liên quan, voucher liên quan, thời gian.
        attributes: ['point_transaction_id', 'reason_type', 'points_delta', 'title', 'request_id', 'customer_voucher_id', 'created_at'],
        // Chỉ lấy sổ điểm của đúng khách này.
        where: { customer_id: customerId },
        // Mới nhất lên trước; trùng thời gian thì xếp theo mã giảm dần để thứ tự luôn cố định.
        order: [['created_at', 'DESC'], ['point_transaction_id', 'DESC']],
        // limit: số dòng mỗi trang; offset: bỏ qua các dòng của những trang trước.
        limit, offset: (page - 1) * limit, raw: true,
      });
      // Trả về dòng của trang và tổng số dòng.
      return { rows, count };
    },

    // Danh sách mẫu voucher đang hiệu lực thuộc các nguồn cho trước (vd. PUBLIC, REDEEM).
    listActiveVouchers(sources, now = new Date()) {
      // Lấy nhiều mẫu voucher cùng lúc.
      return Voucher.findAll({
        // Gắn transaction (nếu có).
        ...options,
        // Chỉ lấy các cột đã liệt kê ở VOUCHER_FIELDS.
        attributes: VOUCHER_FIELDS,
        // Nguồn nằm trong danh sách sources và mẫu còn hiệu lực.
        where: { voucher_source: { [Op.in]: sources }, ...activeWhere(now) },
        // Mẫu ít điểm lên trước để khách dễ chọn; trùng thì xếp theo mã.
        order: [['point_cost', 'ASC'], ['voucher_id', 'ASC']],
        // Trả object thường.
        raw: true,
      });
    },

    // Tìm một mẫu đổi điểm (REDEEM) còn hiệu lực theo mã mẫu khách chọn.
    findActiveRedeemTemplate(voucherId, now = new Date()) {
      // Lấy đúng một mẫu.
      return Voucher.findOne({
        // Gắn transaction (đổi điểm chạy trong transaction).
        ...options,
        // Chỉ lấy các cột cần.
        attributes: VOUCHER_FIELDS,
        // Phải đúng mã, đúng loại REDEEM (không cho đổi điểm lấy mã công khai) và còn hiệu lực.
        where: { voucher_id: voucherId, voucher_source: 'REDEEM', ...activeWhere(now) },
        // Trả object thường.
        raw: true,
      });
    },

    // Ví voucher: chỉ của đúng khách (chống IDOR), kèm thông tin mẫu.
    // status: lọc theo trạng thái nếu có (vd. USED); để trống là lấy tất cả.
    async listWallet(customerId, status) {
      // Lấy các mã trong ví của khách.
      const rows = await CustomerVoucher.findAll({
        // Gắn transaction (nếu có).
        ...options,
        // Cột của mã trong ví: mã, trạng thái, ngày phát, ngày hết hạn, ngày dùng, đơn sinh ra mã, đơn đã dùng mã.
        attributes: ['customer_voucher_id', 'voucher_code', 'voucher_status', 'issued_at', 'expires_at', 'used_at', 'source_request_id', 'used_request_id'],
        // Luôn lọc theo khách; chỉ thêm điều kiện trạng thái khi có truyền status.
        where: { customer_id: customerId, ...(status ? { voucher_status: status } : {}) },
        // Nối thêm mẫu voucher (tên, mức giảm...); required: true = chỉ lấy mã có mẫu đi kèm.
        include: [{ model: Voucher, as: 'voucher', attributes: VOUCHER_FIELDS, required: true }],
        // Mã mới phát lên trước.
        order: [['issued_at', 'DESC'], ['customer_voucher_id', 'DESC']],
      });
      // Đổi từng dòng Sequelize (có nối bảng) thành object thường để service xử lý.
      return rows.map((r) => r.get({ plain: true }));
    },

    // Kiểm tra mã ví đã tồn tại chưa (dùng khi sinh mã ngẫu nhiên để tránh trùng).
    async walletCodeExists(code) {
      // Đếm số dòng có mã này; lớn hơn 0 nghĩa là đã có.
      return (await CustomerVoucher.count({ ...options, where: { voucher_code: code } })) > 0;
    },

    // Thêm một mã mới vào ví voucher của khách.
    async insertWalletVoucher(fields) {
      // Tạo dòng mới trong bảng customer_voucher (chạy trong transaction đổi điểm).
      const row = await CustomerVoucher.create(fields, { ...options });
      // Trả object thường (có customer_voucher_id vừa sinh).
      return row.get({ plain: true });
    },

    // Trigger trg_apply_point_transaction cập nhật customer.points / lifetime_points.
    // Ghi một dòng vào sổ điểm (vd. trừ điểm khi đổi voucher).
    async insertPointTransaction(fields) {
      // Tạo dòng mới trong bảng loyalty_point_transaction.
      const row = await PointTxn.create(fields, { ...options });
      // Trả object thường của dòng vừa tạo.
      return row.get({ plain: true });
    },
  };
}
