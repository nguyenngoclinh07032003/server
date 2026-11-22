import { Op } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

const REQUEST_BILL_COLUMNS = [
  'request_id', 'request_code', 'customer_id', 'request_type', 'request_status', 'preferred_payment_method',
  'goods_amount', 'product_discount_amount', 'combo_discount_amount', 'combo_label',
  'voucher_id', 'customer_voucher_id', 'voucher_code_snapshot', 'voucher_discount_amount', 'estimated_total',
  'customer_tier_code', 'warranty_days', 'tier_part_discount_percent',
  'late_compensation_percent', 'late_compensation_max', 'warranty_start_date', 'warranty_end_date',
  'out_of_warranty_at', 'payment_due_date',
];

// Truy vấn hóa đơn, thanh toán, điểm hoàn thành đơn (chỉ SQL qua ORM, không có nghiệp vụ).
export function createBillingRepository(context) {
  const { models, options } = ormContext(context);
  const {
    service_request: Request, quotation: Quotation, quotation_item: QuotationItem, customer: Customer,
    payment: Payment, online_payment_transaction: OnlineTxn, loyalty_point_transaction: PointTxn,
    customer_voucher: CustomerVoucher, voucher: Voucher,
    technician_assignment: Assignment, repair_visit: Visit, request_status_history: History,
  } = models;

  return {
    async findRequest(requestId, { forUpdate = false } = {}) {
      return Request.findOne({
        ...options, where: { request_id: requestId }, attributes: REQUEST_BILL_COLUMNS, raw: true,
        ...(forUpdate ? { lock: true } : {}),
      });
    },

    // Phân công + đơn của nó (thợ xem hóa đơn việc mình làm).
    async findAssignmentRequest(assignmentId) {
      const assignment = await Assignment.findOne({ ...options, where: { assignment_id: assignmentId },
        attributes: ['assignment_id', 'technician_id', 'assignment_status', 'visit_id'], raw: true });
      if (!assignment) return null;
      const visit = await Visit.findOne({ ...options, where: { visit_id: assignment.visit_id }, attributes: ['request_id'], raw: true });
      return visit ? { ...assignment, request_id: visit.request_id } : null;
    },

    async findCustomerByUser(userId) {
      return Customer.findOne({ ...options, where: { user_id: userId }, raw: true });
    },

    async findCustomerUserId(customerId) {
      const row = await Customer.findOne({ ...options, where: { customer_id: customerId }, attributes: ['user_id'], raw: true });
      return row?.user_id ?? null;
    },

    // --- Bản gom nhiều đơn (danh sách công nợ): mỗi loại một truy vấn cho cả trang, cùng cột với bản một đơn.
    async findRequests(requestIds) {
      if (!requestIds.length) return [];
      return Request.findAll({ ...options, where: { request_id: { [Op.in]: requestIds } }, attributes: REQUEST_BILL_COLUMNS, raw: true });
    },

    async listApprovedQuotationsFor(requestIds) {
      if (!requestIds.length) return [];
      const rows = await Quotation.findAll({
        ...options,
        where: { request_id: { [Op.in]: requestIds }, quotation_status: 'APPROVED' },
        attributes: ['quotation_id', 'request_id', 'quotation_code', 'quotation_type', 'quotation_status', 'total_amount'],
        include: [{ model: QuotationItem, as: 'items', required: false,
          attributes: ['item_type', 'description_snapshot', 'quantity', 'unit_price', 'is_external_purchase'] }],
        order: [['quotation_id', 'ASC']],
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    async listConfirmedPaymentsFor(requestIds) {
      if (!requestIds.length) return [];
      return Payment.findAll({
        ...options, where: { request_id: { [Op.in]: requestIds }, payment_status: 'CONFIRMED' },
        attributes: ['request_id', 'amount', 'payment_status'], raw: true,
      });
    },

    // Báo giá đã duyệt kèm dòng (để ghép hóa đơn).
    async listApprovedQuotations(requestId) {
      const rows = await Quotation.findAll({
        ...options,
        where: { request_id: requestId, quotation_status: 'APPROVED' },
        attributes: ['quotation_id', 'quotation_code', 'quotation_type', 'quotation_status', 'total_amount'],
        include: [{ model: QuotationItem, as: 'items', required: false,
          attributes: ['item_type', 'description_snapshot', 'quantity', 'unit_price', 'is_external_purchase'] }],
        order: [['quotation_id', 'ASC']],
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    // Khách từ chối báo giá phát sinh lúc thợ đã ở nhà (SUPPLEMENTAL REJECTED) -> đơn hủy có phí kiểm tra.
    async hasRejectedOnSiteQuotation(requestId) {
      return (await Quotation.count({
        ...options, where: { request_id: requestId, quotation_type: 'SUPPLEMENTAL', quotation_status: 'REJECTED' },
      })) > 0;
    },

    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },

    // Đổi trạng thái đơn + ghi lịch sử (changedBy = null: hệ thống).
    async changeStatus({ requestId, from, to, changedBy = null, reason }) {
      await Request.update({ request_status: to }, { ...options, where: { request_id: requestId } });
      await History.create({ request_id: requestId, changed_by: changedBy, previous_status: from, new_status: to, reason }, { ...options });
    },

    async listPayments(requestId) {
      return Payment.findAll({
        ...options, where: { request_id: requestId }, raw: true, order: [['payment_id', 'ASC']],
        // request_id cần cho confirmTransfer (văn phòng xác nhận khoản chuyển khoản đang chờ).
        attributes: ['payment_id', 'request_id', 'amount', 'payment_method', 'payment_channel', 'payment_status',
          'transaction_reference', 'paid_at', 'recorded_by', 'received_by', 'notes', 'created_at'],
      });
    },

    async findPaymentById(paymentId, { forUpdate = false } = {}) {
      return Payment.findOne({ ...options, where: { payment_id: paymentId }, raw: true, ...(forUpdate ? { lock: true } : {}) });
    },

    // Chống xử lý trùng webhook: transaction_reference = 'PAYOS-<mã giao dịch ngân hàng>' (dữ liệu cũ: 'SEPAY-<id>').
    async findPaymentByReference(reference) {
      return Payment.findOne({ ...options, where: { transaction_reference: reference }, attributes: ['payment_id'], raw: true });
    },

    async insertPayment(fields) {
      const row = await Payment.create(fields, { ...options });
      return row.get({ plain: true });
    },

    async updatePayment(paymentId, fields) {
      await Payment.update(fields, { ...options, where: { payment_id: paymentId } });
    },

    async findOnlineTxnByPayment(paymentId) {
      return OnlineTxn.findOne({ ...options, where: { payment_id: paymentId }, raw: true });
    },

    async insertOnlineTxn(fields) {
      const row = await OnlineTxn.create(fields, { ...options });
      return row.get({ plain: true });
    },

    async updateOnlineTxn(id, fields) {
      await OnlineTxn.update(fields, { ...options, where: { online_transaction_id: id } });
    },

    async hasPointTransaction(requestId, reasonType) {
      return Boolean(await PointTxn.findOne({ ...options, where: { request_id: requestId, reason_type: reasonType },
        attributes: ['point_transaction_id'], raw: true }));
    },

    async insertPointTransaction(fields) {
      await PointTxn.create(fields, { ...options });
    },

    // Ví voucher: khóa (dùng khi đặt đơn) / trả lại (hủy đơn, từ chối báo giá).
    async findWalletVoucher(customerVoucherId, { forUpdate = false } = {}) {
      return CustomerVoucher.findOne({ ...options, where: { customer_voucher_id: customerVoucherId }, raw: true,
        ...(forUpdate ? { lock: true } : {}) });
    },

    async findWalletVoucherByCode(code, { forUpdate = false } = {}) {
      return CustomerVoucher.findOne({ ...options, where: { voucher_code: code }, raw: true,
        ...(forUpdate ? { lock: true } : {}) });
    },

    async findVoucherTemplate(where) {
      return Voucher.findOne({ ...options, where, raw: true });
    },

    async updateWalletVoucher(customerVoucherId, fields) {
      await CustomerVoucher.update(fields, { ...options, where: { customer_voucher_id: customerVoucherId } });
    },
  };
}
