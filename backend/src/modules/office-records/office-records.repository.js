import { Op } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';
import { createMaterialWarrantyRepository } from '../material-warranties/material-warranties.repository.js';

// Biên bản nghiệm thu và hóa đơn chứng từ của đơn (bảng acceptance_record, invoice_record). Chỉ SQL qua ORM.
export function createOfficeRecordsRepository(context) {
  const { models, options } = ormContext(context);
  const {
    service_request: Request, acceptance_record: Acceptance, invoice_record: Invoice, request_status_history: History,
    customer: Customer,
  } = models;
  // forUpdate = true -> thêm khóa dòng (SELECT ... FOR UPDATE) vào truy vấn.
  const lock = (forUpdate) => (forUpdate ? { lock: true } : {});
  // CRUD theo khóa chính qua base repository; cột được phép ghi = các trường văn phòng nhập.
  const acceptances = createBaseRepository(context, { model: 'acceptance_record', idColumn: 'acceptance_id',
    writable: ['request_id', 'recorded_by', 'acceptance_date', 'acceptance_outcome', 'customer_confirmation_method', 'notes'] });
  const invoices = createBaseRepository(context, { model: 'invoice_record', idColumn: 'invoice_id',
    writable: ['request_id', 'recorded_by', 'invoice_reference', 'issued_date', 'invoice_amount', 'invoice_status', 'notes'] });

  return {
    // Thông tin đơn cần cho biên bản / bảo hành; null nếu không có.
    async findRequest(requestId, { forUpdate = false } = {}) {
      return Request.findOne({
        ...options, where: { request_id: requestId }, raw: true,
        attributes: ['request_id', 'request_code', 'customer_id', 'request_status', 'request_type', 'warranty_days',
          'warranty_start_date', 'membership_support_end_date'],
        ...lock(forUpdate),
      });
    },

    // Điểm trọn đời của khách (tính hạng lúc nghiệm thu cho giai đoạn 2 "hỗ trợ thành viên"); không có -> 0.
    async customerLifetimePoints(customerId) {
      const row = await Customer.findOne({ ...options, where: { customer_id: customerId }, attributes: ['lifetime_points'], raw: true });
      return Number(row?.lifetime_points ?? 0);
    },

    // Lần đầu đơn vào một trong các trạng thái "đã sửa xong" (theo lịch sử trạng thái); không có -> null.
    async finishedAt(requestId, statuses) {
      const row = await History.findOne({
        ...options, where: { request_id: requestId, new_status: { [Op.in]: statuses } },
        attributes: ['changed_at'], order: [['changed_at', 'ASC']], raw: true,
      });
      return row?.changed_at ?? null;
    },

    // Ghi ngày bắt đầu / hết hạn bảo hành khi có biên bản nghiệm thu PASSED đầu tiên.
    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },

    // Nghiệm thu PASSED: kích hoạt bảo hành linh kiện của đơn (material_warranty PENDING -> ACTIVE). Trả số dòng.
    async activateMaterialWarranties(requestId, startYmd) {
      return createMaterialWarrantyRepository(context).activateForRequest(requestId, startYmd);
    },

    // Mọi biên bản nghiệm thu của đơn, theo thứ tự tạo.
    async listAcceptances(requestId) {
      return Acceptance.findAll({ ...options, where: { request_id: requestId }, order: [['acceptance_id', 'ASC']], raw: true });
    },

    // Biên bản theo id, phải thuộc đúng đơn; null nếu không khớp.
    findAcceptance(acceptanceId, requestId, { forUpdate = false } = {}) {
      return acceptances.findById(acceptanceId, { where: { request_id: requestId }, forUpdate });
    },

    // Tạo biên bản, trả về object thường.
    insertAcceptance: acceptances.insert,

    // Cập nhật biên bản rồi đọc lại bản mới nhất.
    updateAcceptance: acceptances.update,

    // Mọi hóa đơn chứng từ của đơn, theo thứ tự tạo.
    async listInvoices(requestId) {
      return Invoice.findAll({ ...options, where: { request_id: requestId }, order: [['invoice_id', 'ASC']], raw: true });
    },

    // Hóa đơn theo id, phải thuộc đúng đơn; null nếu không khớp.
    findInvoice(invoiceId, requestId, { forUpdate = false } = {}) {
      return invoices.findById(invoiceId, { where: { request_id: requestId }, forUpdate });
    },

    // Số hóa đơn đang hiệu lực (chưa hủy) trùng, bỏ qua chính hóa đơn đang sửa.
    async findActiveInvoiceByReference(reference, exceptInvoiceId = null) {
      const where = { invoice_reference: reference, invoice_status: { [Op.ne]: 'CANCELLED' } };
      if (exceptInvoiceId) where.invoice_id = { [Op.ne]: exceptInvoiceId };
      return Invoice.findOne({ ...options, where, attributes: ['invoice_id'], raw: true });
    },

    // Tạo hóa đơn chứng từ, trả về object thường.
    insertInvoice: invoices.insert,

    // Cập nhật hóa đơn rồi đọc lại bản mới nhất.
    updateInvoice: invoices.update,
  };
}
