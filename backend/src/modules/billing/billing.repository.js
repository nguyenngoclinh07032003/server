import { Op, QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createMaterialWarrantyRepository } from '../material-warranties/material-warranties.repository.js';

// Tài khoản "Hệ thống" (seed.sql) đứng tên các thao tác tự động, vd. nghiệm thu khi khách trả đủ qua payOS.
// Bị khóa (LOCKED) và mật khẩu không hợp lệ nên không đăng nhập được.
export const SYSTEM_USERNAME = 'system';

// Các cột của bảng service_request cần để tính hóa đơn (chỉ đọc đúng các cột này, không lấy thừa).
const REQUEST_BILL_COLUMNS = [
  'request_id', 'request_code', 'customer_id', 'request_type', 'request_status', 'preferred_payment_method',
  'goods_amount', 'product_discount_amount', 'combo_discount_amount', 'combo_label',
  'voucher_id', 'customer_voucher_id', 'voucher_code_snapshot', 'voucher_discount_amount', 'estimated_total',
  'customer_tier_code', 'warranty_days', 'tier_part_discount_percent',
  'late_compensation_percent', 'late_compensation_max', 'warranty_start_date', 'warranty_end_date',
  'out_of_warranty_at', 'payment_due_date',
  // Bảo hành 2 giai đoạn: loại đơn bảo hành (FOLLOW_UP_INSPECTION tính tiền theo báo giá) + giai đoạn 2 đã mở chưa.
  'warranty_kind', 'membership_support_end_date',
];

// Truy vấn hóa đơn, thanh toán, điểm hoàn thành đơn (chỉ SQL qua ORM, không có nghiệp vụ).
// context: transaction đang mở (hoặc không có -> dùng kết nối chung).
export function createBillingRepository(context) {
  const { models, options } = ormContext(context);
  const {
    service_request: Request, quotation: Quotation, quotation_item: QuotationItem, customer: Customer,
    payment: Payment, online_payment_transaction: OnlineTxn, loyalty_point_transaction: PointTxn,
    customer_voucher: CustomerVoucher, voucher: Voucher,
    technician_assignment: Assignment, repair_visit: Visit, request_status_history: History,
    user_account: UserAccount, acceptance_record: Acceptance, repair_result_review: ResultReview,
    service_request_service: RequestService,
  } = models;
  const select = (sql, replacements) => Request.sequelize.query(sql, { ...options, replacements, type: QueryTypes.SELECT });

  return {
    // Đơn với các cột cần cho hóa đơn; forUpdate = true thì khóa dòng (SELECT ... FOR UPDATE, cần transaction).
    async findRequest(requestId, { forUpdate = false } = {}) {
      return Request.findOne({
        ...options, where: { request_id: requestId }, attributes: REQUEST_BILL_COLUMNS, raw: true,
        ...(forUpdate ? { lock: true } : {}),
      });
    },

    // Phân công + đơn của nó (thợ xem hóa đơn việc mình làm).
    async findAssignmentRequest(assignmentId) {
      const assignment = await Assignment.findOne({ ...options, where: { assignment_id: assignmentId },
        attributes: ['assignment_id', 'technician_id', 'assignment_status', 'assignment_role', 'visit_id'], raw: true });
      if (!assignment) return null;
      const visit = await Visit.findOne({ ...options, where: { visit_id: assignment.visit_id }, attributes: ['request_id'], raw: true });
      return visit ? { ...assignment, request_id: visit.request_id } : null;
    },

    // Số thợ (chính + phụ) chưa bị hủy của một lượt đến — đầu vào chia hoa hồng cho đội.
    async countVisitTechnicians(visitId) {
      return Assignment.count({ ...options, where: { visit_id: visitId, assignment_status: { [Op.ne]: 'CANCELLED' } } });
    },

    // Các dịch vụ khách đặt trong đơn (giá chốt lúc đặt) — đầu vào hoa hồng thợ (tổng tiền dịch vụ, không tính vật tư).
    async listRequestServices(requestId) {
      return RequestService.findAll({ ...options, where: { request_id: requestId },
        attributes: ['service_id', 'service_name_snapshot', 'selected_price', 'quantity'], order: [['request_service_id', 'ASC']], raw: true });
    },

    // Hồ sơ khách của tài khoản (null nếu chưa có).
    async findCustomerByUser(userId) {
      return Customer.findOne({ ...options, where: { user_id: userId }, raw: true });
    },

    // user_id của khách (null nếu khách không có tài khoản, vd. khách đặt qua hotline).
    async findCustomerUserId(customerId) {
      const row = await Customer.findOne({ ...options, where: { customer_id: customerId }, attributes: ['user_id'], raw: true });
      return row?.user_id ?? null;
    },

    // --- Bản gom nhiều đơn (danh sách công nợ, nhãn thanh toán danh sách đơn văn phòng): mỗi loại một truy vấn cho cả trang,
    // cùng cột với bản một đơn. SQL thuần thay cho findAll của ORM (đo TC-PERF-003 14/12/2026: ORM tốn CPU Node gấp nhiều lần);
    // kiểu giá trị như cũ (pg trả BIGINT / NUMERIC dạng chuỗi), chỉ đọc dữ liệu, không đổi công thức tính tiền.
    findRequests(requestIds) {
      if (!requestIds.length) return Promise.resolve([]);
      return select(`SELECT ${REQUEST_BILL_COLUMNS.join(', ')} FROM hrmss.service_request WHERE request_id IN (:ids)`, { ids: requestIds });
    },

    // Báo giá đã duyệt (kèm dòng) của nhiều đơn.
    async listApprovedQuotationsFor(requestIds) {
      if (!requestIds.length) return [];
      const rows = await select(`
        SELECT q.quotation_id, q.request_id, q.quotation_code, q.quotation_type, q.quotation_status, q.total_amount,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('item_type', i.item_type, 'description_snapshot', i.description_snapshot,
                   'quantity', i.quantity::text, 'unit_price', i.unit_price::text, 'is_external_purchase', i.is_external_purchase)
                   ORDER BY i.quotation_item_id)
                 FROM hrmss.quotation_item i WHERE i.quotation_id = q.quotation_id), '[]'::jsonb) AS items
          FROM hrmss.quotation q
         WHERE q.request_id IN (:ids) AND q.quotation_status = 'APPROVED'
         ORDER BY q.quotation_id`, { ids: requestIds });
      return rows.map((q) => ({
        ...q,
        items: q.items.map((i) => ({ item_type: i.item_type, description_snapshot: i.description_snapshot, quantity: i.quantity,
          unit_price: i.unit_price, is_external_purchase: i.is_external_purchase })),
      }));
    },

    // Các khoản thanh toán CONFIRMED của nhiều đơn.
    listConfirmedPaymentsFor(requestIds) {
      if (!requestIds.length) return Promise.resolve([]);
      return select(`SELECT request_id, amount, payment_status FROM hrmss.payment
        WHERE request_id IN (:ids) AND payment_status = 'CONFIRMED'`, { ids: requestIds });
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

    // Điểm trọn đời của khách (tính hạng lúc tự nghiệm thu cho giai đoạn 2 "hỗ trợ thành viên"); không có -> 0.
    async customerLifetimePoints(customerId) {
      const row = await Customer.findOne({ ...options, where: { customer_id: customerId }, attributes: ['lifetime_points'], raw: true });
      return Number(row?.lifetime_points ?? 0);
    },

    // Cập nhật cột của đơn (không ghi lịch sử trạng thái — đổi trạng thái thì dùng changeStatus).
    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },

    // Nghiệm thu PASSED: kích hoạt bảo hành linh kiện của đơn (material_warranty PENDING -> ACTIVE). Trả số dòng.
    async activateMaterialWarranties(requestId, startYmd) {
      return createMaterialWarrantyRepository(context).activateForRequest(requestId, startYmd);
    },

    // Đổi trạng thái đơn + ghi lịch sử (changedBy = null: hệ thống).
    async changeStatus({ requestId, from, to, changedBy = null, reason }) {
      await Request.update({ request_status: to }, { ...options, where: { request_id: requestId } });
      await History.create({ request_id: requestId, changed_by: changedBy, previous_status: from, new_status: to, reason }, { ...options });
    },

    // Mọi khoản thanh toán của đơn (mọi trạng thái), cũ trước.
    async listPayments(requestId) {
      return Payment.findAll({
        ...options, where: { request_id: requestId }, raw: true, order: [['payment_id', 'ASC']],
        // request_id cần cho confirmTransfer (văn phòng xác nhận khoản chuyển khoản đang chờ).
        attributes: ['payment_id', 'request_id', 'amount', 'payment_method', 'payment_channel', 'payment_status',
          'transaction_reference', 'paid_at', 'recorded_by', 'received_by', 'notes', 'created_at'],
      });
    },

    // Một khoản thanh toán; forUpdate = true thì khóa dòng (khóa đơn trước rồi mới khóa khoản này).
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

    // Giao dịch trực tuyến (link payOS) gắn với khoản thanh toán; không có -> null.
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

    // Đơn đã có dòng điểm loại này chưa (chống cộng điểm 2 lần).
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

    // Voucher trong ví theo mã (của bất kỳ khách nào — nơi gọi phải kiểm tra chủ sở hữu).
    async findWalletVoucherByCode(code, { forUpdate = false } = {}) {
      return CustomerVoucher.findOne({ ...options, where: { voucher_code: code }, raw: true,
        ...(forUpdate ? { lock: true } : {}) });
    },

    // Mẫu voucher (chương trình) theo điều kiện truyền vào.
    async findVoucherTemplate(where) {
      return Voucher.findOne({ ...options, where, raw: true });
    },

    async updateWalletVoucher(customerVoucherId, fields) {
      await CustomerVoucher.update(fields, { ...options, where: { customer_voucher_id: customerVoucherId } });
    },

    // ---- Nghiệm thu tự động payOS / đối soát tiền mặt (tài liệu nghiệm thu theo phương thức thanh toán 22/11/2026) ----

    // Giao dịch (transaction) của repo: để nghiệp vụ gửi thông báo / realtime sau khi commit đúng giao dịch này.
    context,

    // user_id của tài khoản "Hệ thống"; thiếu (chưa chạy seed.sql) -> null.
    async findSystemUserId() {
      const row = await UserAccount.findOne({ ...options, where: { username: SYSTEM_USERNAME }, attributes: ['user_id'], raw: true });
      return row?.user_id ?? null;
    },

    // Các biên bản nghiệm thu của đơn, cũ trước.
    listAcceptances(requestId) {
      return Acceptance.findAll({
        ...options, where: { request_id: requestId }, raw: true, order: [['acceptance_id', 'ASC']],
        attributes: ['acceptance_id', 'acceptance_outcome', 'customer_confirmation_method', 'acceptance_date'],
      });
    },

    async insertAcceptance(fields) {
      const row = await Acceptance.create(fields, { ...options });
      return row.get({ plain: true });
    },

    // Lượt đến mới nhất của đơn (gắn kết quả duyệt như văn phòng nghiệm thu tay).
    latestVisit(requestId) {
      return Visit.findOne({
        ...options, where: { request_id: requestId }, attributes: ['visit_id'], order: [['visit_number', 'DESC']], raw: true,
      });
    },

    // Ghi kết quả duyệt lượt đến (repair_result_review).
    async insertResultReview(fields) {
      await ResultReview.create(fields, { ...options });
    },

    // Thợ CHÍNH làm lượt đến (phân công đang làm / đã xong, không tính phân công đã hủy; bỏ qua thợ phụ).
    async technicianOfVisit(visitId) {
      const row = await Assignment.findOne({
        ...options, where: { visit_id: visitId, assignment_role: 'LEAD', assignment_status: { [Op.in]: ['ACTIVE', 'ENDED'] } },
        attributes: ['technician_id'], order: [['assignment_id', 'DESC']], raw: true,
      });
      return row?.technician_id ?? null;
    },

    // Khoản đã xác nhận của các đơn kèm vai trò người nhận và đợt bàn giao gần nhất chứa khoản đó
    // (tiền mặt thợ nhận phải nộp về văn phòng; cùng điều kiện với module cash-handovers).
    confirmedPaymentsWithHandover(requestIds) {
      if (!requestIds.length) return Promise.resolve([]);
      return select(`
        SELECT p.request_id, p.payment_id, p.amount, p.payment_method, p.payment_channel, p.transaction_reference,
               r.role_code AS receiver_role, hh.handover_id, hh.handover_status
          FROM hrmss.payment p
          LEFT JOIN hrmss.user_account u ON u.user_id = p.received_by
          LEFT JOIN hrmss.role r ON r.role_id = u.role_id
          LEFT JOIN LATERAL (
            SELECT h.handover_id, h.handover_status
              FROM hrmss.collection_handover_item i
              JOIN hrmss.collection_handover h ON h.handover_id = i.handover_id
             WHERE i.payment_id = p.payment_id
             ORDER BY h.handover_id DESC LIMIT 1) hh ON TRUE
         WHERE p.request_id IN (:ids) AND p.payment_status = 'CONFIRMED'
         ORDER BY p.payment_id`, { ids: requestIds });
    },

    // Đơn có biên bản nghiệm thu tự động payOS (để web gắn nhãn "Tự động hoàn thành").
    async autoAcceptedRequestIds(requestIds) {
      if (!requestIds.length) return new Set();
      const rows = await select(`SELECT request_id FROM hrmss.acceptance_record
        WHERE request_id IN (:ids) AND customer_confirmation_method = 'PAYOS_AUTO'`, { ids: requestIds });
      return new Set(rows.map((r) => String(r.request_id)));
    },

    // Link payOS của một đơn (mới nhất trước) kèm trạng thái khoản thanh toán của link.
    payosLinksOfRequest(requestId, limit = 5) {
      return select(`
        SELECT t.payment_id, t.provider_payload, p.payment_status, p.request_id
          FROM hrmss.online_payment_transaction t
          JOIN hrmss.payment p ON p.payment_id = t.payment_id
         WHERE p.request_id = :requestId AND t.provider = 'PAYOS'
         ORDER BY t.online_transaction_id DESC LIMIT :limit`, { requestId, limit });
    },

    // Link payOS còn chờ tiền, tạo trong khoảng [createdAfter, createdBefore] (quét định kỳ khi webhook trễ / mất).
    // created_at lưu giờ UTC; replacements của Sequelize định dạng Date theo giờ MÁY -> tự đổi sang chuỗi UTC.
    pendingPayosLinks({ createdAfter, createdBefore, limit }) {
      const utc = (d) => new Date(d).toISOString().replace('T', ' ').replace('Z', '');
      return select(`
        SELECT t.payment_id, t.provider_payload, p.request_id
          FROM hrmss.online_payment_transaction t
          JOIN hrmss.payment p ON p.payment_id = t.payment_id
         WHERE t.provider = 'PAYOS' AND p.payment_status = 'PENDING'
           AND t.created_at >= :createdAfter AND t.created_at <= :createdBefore
         ORDER BY t.online_transaction_id ASC LIMIT :limit`, { createdAfter: utc(createdAfter), createdBefore: utc(createdBefore), limit });
    },
  };
}
