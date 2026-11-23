// Op: toán tử điều kiện của Sequelize (vd. Op.in = "nằm trong danh sách"); QueryTypes.SELECT: báo truy vấn thô là SELECT.
import { Op, QueryTypes } from 'sequelize';
// ormContext: lấy bộ model (bảng) + options chứa transaction hiện tại, để mọi truy vấn chạy chung một giao dịch.
import { ormContext } from '../../db/orm-context.js';

// Tài khoản "Hệ thống" (seed.sql) đứng tên các thao tác tự động, vd. nghiệm thu khi khách trả đủ qua payOS.
// Bị khóa (LOCKED) và mật khẩu không hợp lệ nên không đăng nhập được.
export const SYSTEM_USERNAME = 'system';

// Các cột của bảng service_request cần để tính hóa đơn (chỉ đọc đúng các cột này, không lấy thừa).
const REQUEST_BILL_COLUMNS = [
  // Định danh đơn: mã, khách, loại đơn (thường / bảo hành), trạng thái, cách trả khách đã chọn.
  'request_id', 'request_code', 'customer_id', 'request_type', 'request_status', 'preferred_payment_method',
  // Tiền hàng lúc đặt và các khoản giảm (giảm giá dịch vụ, combo).
  'goods_amount', 'product_discount_amount', 'combo_discount_amount', 'combo_label',
  // Voucher đã áp lúc đặt + số tiền giảm của voucher + tổng tạm tính.
  'voucher_id', 'customer_voucher_id', 'voucher_code_snapshot', 'voucher_discount_amount', 'estimated_total',
  // Hạng khách (giảm % linh kiện) và số ngày bảo hành chụp lúc đặt.
  'customer_tier_code', 'warranty_days', 'tier_part_discount_percent',
  // Bồi thường khi thợ đến trễ (% và mức tối đa) + ngày bắt đầu / hết bảo hành.
  'late_compensation_percent', 'late_compensation_max', 'warranty_start_date', 'warranty_end_date',
  // Thời điểm đơn bảo hành bị xác định ngoài bảo hành + hạn trả công nợ.
  'out_of_warranty_at', 'payment_due_date',
];

// Truy vấn hóa đơn, thanh toán, điểm hoàn thành đơn (chỉ SQL qua ORM, không có nghiệp vụ).
// context: transaction đang mở (hoặc không có -> dùng kết nối chung).
export function createBillingRepository(context) {
  // models: các bảng đã khai báo; options: chứa transaction để truyền vào mỗi truy vấn.
  const { models, options } = ormContext(context);
  // Lấy model của từng bảng và đặt tên ngắn cho dễ đọc (vd. bảng payment -> Payment).
  const {
    // Đơn, báo giá, dòng báo giá, khách hàng.
    service_request: Request, quotation: Quotation, quotation_item: QuotationItem, customer: Customer,
    // Khoản thanh toán, giao dịch trực tuyến (payOS), giao dịch điểm thưởng.
    payment: Payment, online_payment_transaction: OnlineTxn, loyalty_point_transaction: PointTxn,
    // Voucher trong ví khách và mẫu voucher.
    customer_voucher: CustomerVoucher, voucher: Voucher,
    // Phân công thợ, lượt đến sửa, lịch sử trạng thái đơn.
    technician_assignment: Assignment, repair_visit: Visit, request_status_history: History,
    // Tài khoản, biên bản nghiệm thu, kết quả duyệt lượt sửa.
    user_account: UserAccount, acceptance_record: Acceptance, repair_result_review: ResultReview,
  } = models;
  // select: chạy câu SQL thô có tham số (:ten) trong cùng transaction, trả về mảng dòng (chống SQL injection nhờ replacements).
  const select = (sql, replacements) => Request.sequelize.query(sql, { ...options, replacements, type: QueryTypes.SELECT });

  // Trả object gồm các hàm truy vấn để service gọi.
  return {
    // Đọc một đơn với các cột hóa đơn. forUpdate = true -> khóa dòng (SELECT ... FOR UPDATE) tới hết transaction,
    // để 2 thao tác tiền cùng lúc trên một đơn phải xếp hàng, không ghi đè nhau.
    async findRequest(requestId, { forUpdate = false } = {}) {
      // raw: true -> trả object JS thường thay vì đối tượng model.
      return Request.findOne({
        ...options, where: { request_id: requestId }, attributes: REQUEST_BILL_COLUMNS, raw: true,
        // Chỉ thêm lock khi cần khóa dòng.
        ...(forUpdate ? { lock: true } : {}),
      });
    },

    // Phân công + đơn của nó (thợ xem hóa đơn việc mình làm).
    async findAssignmentRequest(assignmentId) {
      // assignment: dòng phân công (thợ nào, trạng thái, thuộc lượt đến nào).
      const assignment = await Assignment.findOne({ ...options, where: { assignment_id: assignmentId },
        attributes: ['assignment_id', 'technician_id', 'assignment_status', 'visit_id'], raw: true });
      // Không có phân công này -> null (service trả 404).
      if (!assignment) return null;
      // visit: lượt đến của phân công, để biết thuộc đơn (request_id) nào.
      const visit = await Visit.findOne({ ...options, where: { visit_id: assignment.visit_id }, attributes: ['request_id'], raw: true });
      // Gộp phân công + request_id; không tìm thấy lượt đến -> null.
      return visit ? { ...assignment, request_id: visit.request_id } : null;
    },

    // Tìm hồ sơ khách hàng theo tài khoản đăng nhập (dùng để kiểm tra đơn có đúng của khách không).
    async findCustomerByUser(userId) {
      return Customer.findOne({ ...options, where: { user_id: userId }, raw: true });
    },

    // Ngược lại: từ customer_id lấy user_id của tài khoản khách (để gửi thông báo).
    async findCustomerUserId(customerId) {
      // row: chỉ đọc cột user_id.
      const row = await Customer.findOne({ ...options, where: { customer_id: customerId }, attributes: ['user_id'], raw: true });
      // Không có khách -> null.
      return row?.user_id ?? null;
    },

    // --- Bản gom nhiều đơn (danh sách công nợ): mỗi loại một truy vấn cho cả trang, cùng cột với bản một đơn.
    async findRequests(requestIds) {
      // Danh sách rỗng -> trả rỗng luôn, khỏi gọi DB.
      if (!requestIds.length) return [];
      // Đọc nhiều đơn một lần: request_id IN (...).
      return Request.findAll({ ...options, where: { request_id: { [Op.in]: requestIds } }, attributes: REQUEST_BILL_COLUMNS, raw: true });
    },

    // Báo giá đã duyệt (APPROVED) của nhiều đơn, kèm các dòng báo giá — để tính hóa đơn cả trang một lần.
    async listApprovedQuotationsFor(requestIds) {
      // Không có đơn nào -> trả rỗng.
      if (!requestIds.length) return [];
      // rows: báo giá đã duyệt của các đơn.
      const rows = await Quotation.findAll({
        // options chứa transaction.
        ...options,
        // Điều kiện: thuộc các đơn trong danh sách và đã được khách duyệt.
        where: { request_id: { [Op.in]: requestIds }, quotation_status: 'APPROVED' },
        // Các cột cần cho hóa đơn: mã, loại (ban đầu / phát sinh), tổng tiền.
        attributes: ['quotation_id', 'request_id', 'quotation_code', 'quotation_type', 'quotation_status', 'total_amount'],
        // Kèm các dòng báo giá (items); required: false -> báo giá không có dòng vẫn được trả.
        include: [{ model: QuotationItem, as: 'items', required: false,
          attributes: ['item_type', 'description_snapshot', 'quantity', 'unit_price', 'is_external_purchase'] }],
        // Xếp theo id tăng dần (báo giá cũ trước).
        order: [['quotation_id', 'ASC']],
      });
      // Đổi từng dòng model (có items lồng) thành object JS thường.
      return rows.map((r) => r.get({ plain: true }));
    },

    // Các khoản đã xác nhận (CONFIRMED) của nhiều đơn — để tính "đã trả bao nhiêu" cho cả trang.
    async listConfirmedPaymentsFor(requestIds) {
      // Không có đơn nào -> trả rỗng.
      if (!requestIds.length) return [];
      // Chỉ cần request_id + số tiền + trạng thái.
      return Payment.findAll({
        ...options, where: { request_id: { [Op.in]: requestIds }, payment_status: 'CONFIRMED' },
        attributes: ['request_id', 'amount', 'payment_status'], raw: true,
      });
    },

    // Báo giá đã duyệt kèm dòng (để ghép hóa đơn).
    async listApprovedQuotations(requestId) {
      // rows: báo giá APPROVED của một đơn.
      const rows = await Quotation.findAll({
        // options chứa transaction.
        ...options,
        // Chỉ lấy báo giá của đơn này và đã được duyệt (báo giá bị từ chối không tính tiền).
        where: { request_id: requestId, quotation_status: 'APPROVED' },
        // Cột cần cho hóa đơn: loại báo giá (ban đầu / phát sinh) và tổng tiền.
        attributes: ['quotation_id', 'quotation_code', 'quotation_type', 'quotation_status', 'total_amount'],
        // Kèm các dòng báo giá (vật tư, công...) để tính giảm giá linh kiện theo hạng và tiền mua ngoài.
        include: [{ model: QuotationItem, as: 'items', required: false,
          attributes: ['item_type', 'description_snapshot', 'quantity', 'unit_price', 'is_external_purchase'] }],
        // Xếp báo giá cũ trước.
        order: [['quotation_id', 'ASC']],
      });
      // Đổi thành object JS thường (có mảng items lồng).
      return rows.map((r) => r.get({ plain: true }));
    },

    // Khách từ chối báo giá phát sinh lúc thợ đã ở nhà (SUPPLEMENTAL REJECTED) -> đơn hủy có phí kiểm tra.
    async hasRejectedOnSiteQuotation(requestId) {
      // Đếm số báo giá phát sinh bị từ chối; > 0 nghĩa là có.
      return (await Quotation.count({
        ...options, where: { request_id: requestId, quotation_type: 'SUPPLEMENTAL', quotation_status: 'REJECTED' },
      })) > 0;
    },

    // Cập nhật một số cột của đơn (vd. cách trả, hạn trả nợ, ngày bảo hành); fields do service chọn sẵn.
    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },

    // Đổi trạng thái đơn + ghi lịch sử (changedBy = null: hệ thống).
    async changeStatus({ requestId, from, to, changedBy = null, reason }) {
      // Đặt trạng thái mới cho đơn.
      await Request.update({ request_status: to }, { ...options, where: { request_id: requestId } });
      // Ghi một dòng lịch sử: ai đổi, từ trạng thái nào sang trạng thái nào, lý do (app hiện dòng thời gian đơn).
      await History.create({ request_id: requestId, changed_by: changedBy, previous_status: from, new_status: to, reason }, { ...options });
    },

    // Mọi khoản thanh toán của một đơn (cũ trước), để tính đã trả / đang chờ và hiện lịch sử thanh toán.
    async listPayments(requestId) {
      return Payment.findAll({
        ...options, where: { request_id: requestId }, raw: true, order: [['payment_id', 'ASC']],
        // request_id cần cho confirmTransfer (văn phòng xác nhận khoản chuyển khoản đang chờ).
        attributes: ['payment_id', 'request_id', 'amount', 'payment_method', 'payment_channel', 'payment_status',
          'transaction_reference', 'paid_at', 'recorded_by', 'received_by', 'notes', 'created_at'],
      });
    },

    // Đọc một khoản thanh toán theo id; forUpdate = true -> khóa dòng để 2 webhook cùng lúc không ghi tiền 2 lần.
    async findPaymentById(paymentId, { forUpdate = false } = {}) {
      return Payment.findOne({ ...options, where: { payment_id: paymentId }, raw: true, ...(forUpdate ? { lock: true } : {}) });
    },

    // Chống xử lý trùng webhook: transaction_reference = 'PAYOS-<mã giao dịch ngân hàng>' (dữ liệu cũ: 'SEPAY-<id>').
    async findPaymentByReference(reference) {
      // Chỉ cần biết có hay không nên chỉ đọc cột payment_id.
      return Payment.findOne({ ...options, where: { transaction_reference: reference }, attributes: ['payment_id'], raw: true });
    },

    // Thêm một khoản thanh toán mới (tiền mặt / chuyển khoản); trả dòng vừa tạo (có payment_id).
    async insertPayment(fields) {
      // row: bản ghi vừa INSERT.
      const row = await Payment.create(fields, { ...options });
      // Đổi thành object JS thường.
      return row.get({ plain: true });
    },

    // Sửa một khoản thanh toán (vd. PENDING -> CONFIRMED / FAILED, đổi số tiền).
    async updatePayment(paymentId, fields) {
      await Payment.update(fields, { ...options, where: { payment_id: paymentId } });
    },

    // Giao dịch trực tuyến (link payOS) gắn với một khoản thanh toán.
    async findOnlineTxnByPayment(paymentId) {
      return OnlineTxn.findOne({ ...options, where: { payment_id: paymentId }, raw: true });
    },

    // Lưu giao dịch trực tuyến mới (thông tin link payOS) và trả dòng vừa tạo.
    async insertOnlineTxn(fields) {
      // row: bản ghi vừa INSERT.
      const row = await OnlineTxn.create(fields, { ...options });
      // Đổi thành object JS thường.
      return row.get({ plain: true });
    },

    // Cập nhật giao dịch trực tuyến (vd. SUCCESS / FAILED, số tiền còn chờ).
    async updateOnlineTxn(id, fields) {
      await OnlineTxn.update(fields, { ...options, where: { online_transaction_id: id } });
    },

    // Đơn đã có giao dịch điểm loại này chưa (vd. ORDER_COMPLETED) — để không cộng điểm 2 lần.
    async hasPointTransaction(requestId, reasonType) {
      // Tìm 1 dòng; Boolean(...) đổi kết quả thành true / false.
      return Boolean(await PointTxn.findOne({ ...options, where: { request_id: requestId, reason_type: reasonType },
        attributes: ['point_transaction_id'], raw: true }));
    },

    // Ghi một giao dịch cộng / trừ điểm thưởng cho khách.
    async insertPointTransaction(fields) {
      await PointTxn.create(fields, { ...options });
    },

    // Ví voucher: khóa (dùng khi đặt đơn) / trả lại (hủy đơn, từ chối báo giá).
    // Tìm voucher trong ví theo id; forUpdate = true -> khóa dòng để một voucher không bị dùng cho 2 đơn cùng lúc.
    async findWalletVoucher(customerVoucherId, { forUpdate = false } = {}) {
      return CustomerVoucher.findOne({ ...options, where: { customer_voucher_id: customerVoucherId }, raw: true,
        ...(forUpdate ? { lock: true } : {}) });
    },

    // Tìm voucher trong ví theo mã khách nhập (có thể khóa dòng như trên).
    async findWalletVoucherByCode(code, { forUpdate = false } = {}) {
      return CustomerVoucher.findOne({ ...options, where: { voucher_code: code }, raw: true,
        ...(forUpdate ? { lock: true } : {}) });
    },

    // Tìm mẫu voucher (chương trình khuyến mãi) theo điều kiện service truyền vào.
    async findVoucherTemplate(where) {
      return Voucher.findOne({ ...options, where, raw: true });
    },

    // Cập nhật voucher trong ví (đánh dấu đã dùng / trả lại AVAILABLE).
    async updateWalletVoucher(customerVoucherId, fields) {
      await CustomerVoucher.update(fields, { ...options, where: { customer_voucher_id: customerVoucherId } });
    },

    // ---- Nghiệm thu tự động payOS / đối soát tiền mặt (tài liệu nghiệm thu theo phương thức thanh toán 22/11/2026) ----

    // Giao dịch (transaction) của repo: để nghiệp vụ gửi thông báo / realtime sau khi commit đúng giao dịch này.
    context,

    // Lấy user_id của tài khoản "Hệ thống" để đứng tên biên bản nghiệm thu tự động; chưa chạy seed.sql -> null.
    async findSystemUserId() {
      // row: chỉ đọc cột user_id của tài khoản username = 'system'.
      const row = await UserAccount.findOne({ ...options, where: { username: SYSTEM_USERNAME }, attributes: ['user_id'], raw: true });
      // Không có tài khoản -> null (service bỏ qua nghiệm thu tự động, để văn phòng làm tay).
      return row?.user_id ?? null;
    },

    // Các biên bản nghiệm thu của đơn (cũ trước) — để biết đã có biên bản đạt (PASSED) / không đạt (FAILED) chưa.
    listAcceptances(requestId) {
      return Acceptance.findAll({
        ...options, where: { request_id: requestId }, raw: true, order: [['acceptance_id', 'ASC']],
        // Kết quả nghiệm thu, cách khách xác nhận (vd. PAYOS_AUTO), ngày nghiệm thu.
        attributes: ['acceptance_id', 'acceptance_outcome', 'customer_confirmation_method', 'acceptance_date'],
      });
    },

    // Tạo biên bản nghiệm thu mới và trả dòng vừa tạo (có acceptance_id).
    async insertAcceptance(fields) {
      // row: bản ghi vừa INSERT.
      const row = await Acceptance.create(fields, { ...options });
      // Đổi thành object JS thường.
      return row.get({ plain: true });
    },

    // Lượt đến mới nhất của đơn (gắn kết quả duyệt như văn phòng nghiệm thu tay).
    latestVisit(requestId) {
      // Xếp visit_number giảm dần rồi lấy dòng đầu = lượt đến gần nhất.
      return Visit.findOne({
        ...options, where: { request_id: requestId }, attributes: ['visit_id'], order: [['visit_number', 'DESC']], raw: true,
      });
    },

    // Ghi kết quả duyệt lượt sửa (vd. APPROVED khi tự động nghiệm thu).
    async insertResultReview(fields) {
      await ResultReview.create(fields, { ...options });
    },

    // Thợ làm lượt đến (phân công đang làm / đã xong, không tính phân công đã hủy).
    async technicianOfVisit(visitId) {
      // row: phân công mới nhất (assignment_id lớn nhất) còn hiệu lực của lượt đến.
      const row = await Assignment.findOne({
        ...options, where: { visit_id: visitId, assignment_status: { [Op.in]: ['ACTIVE', 'ENDED'] } },
        attributes: ['technician_id'], order: [['assignment_id', 'DESC']], raw: true,
      });
      // Trả id thợ (để gửi thông báo), không có -> null.
      return row?.technician_id ?? null;
    },

    // Khoản đã xác nhận của các đơn kèm vai trò người nhận và đợt bàn giao gần nhất chứa khoản đó
    // (tiền mặt thợ nhận phải nộp về văn phòng; cùng điều kiện với module cash-handovers).
    confirmedPaymentsWithHandover(requestIds) {
      // Không có đơn -> trả mảng rỗng (bọc Promise để nơi gọi await như bình thường).
      if (!requestIds.length) return Promise.resolve([]);
      // SQL: lấy khoản CONFIRMED + role người nhận (TECHNICIAN / nhân viên văn phòng) + đợt bàn giao tiền mặt mới nhất
      // (LEFT JOIN LATERAL ... LIMIT 1); :ids là tham số, không nối chuỗi.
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
      // Không có đơn -> tập rỗng.
      if (!requestIds.length) return new Set();
      // rows: các đơn trong danh sách có biên bản với cách xác nhận PAYOS_AUTO.
      const rows = await Acceptance.findAll({
        ...options, attributes: ['request_id'], raw: true,
        where: { request_id: { [Op.in]: requestIds }, customer_confirmation_method: 'PAYOS_AUTO' },
      });
      // Trả Set các request_id (dạng chuỗi) để tra nhanh "đơn này có tự nghiệm thu không".
      return new Set(rows.map((r) => String(r.request_id)));
    },

    // Link payOS của một đơn (mới nhất trước) kèm trạng thái khoản thanh toán của link.
    // limit = 5: chỉ hỏi lại tối đa 5 link gần nhất khi văn phòng bấm tra soát.
    payosLinksOfRequest(requestId, limit = 5) {
      // SQL: nối giao dịch trực tuyến với khoản thanh toán, chỉ lấy provider = 'PAYOS' của đơn này.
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
      // utc: đổi thời điểm thành chuỗi "YYYY-MM-DD HH:mm:ss.sss" giờ UTC (bỏ chữ T và Z) để so đúng với cột created_at.
      const utc = (d) => new Date(d).toISOString().replace('T', ' ').replace('Z', '');
      // SQL: link payOS có khoản thanh toán còn PENDING, tạo trong khoảng thời gian cho trước, cũ trước, tối đa :limit dòng.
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
