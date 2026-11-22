import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createOfficeRecordsRepository } from './office-records.repository.js';
import { toVnClock, addDaysYmd } from '../customer-requests/warranty-policy.js';
import {
  requestParamsSchema, acceptanceParamsSchema, invoiceParamsSchema,
  createAcceptanceSchema, updateAcceptanceSchema, createInvoiceSchema, updateInvoiceSchema,
} from './office-records.validator.js';

const log = logger.child('OfficeRecords');

// Chỉ lập biên bản / hóa đơn khi thợ đã sửa xong (chờ thanh toán, chờ nghiệm thu hoặc đã hoàn thành).
const FINISHED_STATUSES = Object.freeze(['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'COMPLETED']);

const clean = (v) => (v ? sanitizeRichText(v) : null);
// Chỉ giữ các trường client gửi lên (PATCH); notes đã làm sạch.
const pickDefined = (data) => Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)
  .map(([k, v]) => [k, k === 'notes' ? clean(v) : v]));

const toAcceptance = (r) => ({
  acceptance_id: toId(r.acceptance_id),
  request_id: toId(r.request_id),
  acceptance_outcome: r.acceptance_outcome,
  customer_confirmation_method: r.customer_confirmation_method,
  acceptance_date: toIsoTimestamp(r.acceptance_date),
  notes: r.notes ?? null,
  recorded_by: toId(r.recorded_by),
  created_at: toIsoTimestamp(r.created_at),
  updated_at: toIsoTimestamp(r.updated_at),
});

const toInvoice = (r) => ({
  invoice_id: toId(r.invoice_id),
  request_id: toId(r.request_id),
  invoice_reference: r.invoice_reference,
  issued_date: r.issued_date ? String(r.issued_date).slice(0, 10) : null,
  invoice_amount: Number(r.invoice_amount),
  invoice_status: r.invoice_status,
  notes: r.notes ?? null,
  recorded_by: toId(r.recorded_by),
  created_at: toIsoTimestamp(r.created_at),
  updated_at: toIsoTimestamp(r.updated_at),
});

// Biên bản nghiệm thu (SUC-089→091) và hóa đơn chứng từ (SUC-092→093) do văn phòng ghi cho đơn đã sửa xong.
// Không đổi trạng thái đơn, không tính tiền (đóng đơn vẫn qua POST /office/requests/:id/acceptance).
// Riêng biên bản PASSED đầu tiên của đơn thường: bắt đầu bảo hành (tài liệu E-Warranty 22/11/2026).
export function createOfficeRecordsService({
  transaction = withTransaction,
  repository = createOfficeRecordsRepository,
} = {}) {
  async function requestOr404(repo, requestId, opts) {
    const request = await repo.findRequest(requestId, opts);
    if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
    return request;
  }

  // Ngày bắt đầu = ngày nghiệm thu (giờ VN); hết hạn = bắt đầu + số ngày chụp lúc đặt. Đã có thì giữ nguyên;
  // đơn không có dịch vụ được bảo hành (warranty_days NULL) thì không bắt đầu gì.
  async function startWarranty(repo, request, record) {
    const days = Number(request.warranty_days);
    if (record.acceptance_outcome !== 'PASSED' || request.request_type !== 'STANDARD' || request.warranty_start_date || !(days > 0)) return null;
    const start = toVnClock(new Date(record.acceptance_date ?? Date.now())).ymd;
    const warranty = { warranty_start_date: start, warranty_end_date: addDaysYmd(start, days) };
    await repo.updateRequest(request.request_id, warranty);
    return warranty;
  }

  // Ngày nghiệm thu không được trước ngày đơn được sửa xong (so theo ngày giờ VN): nhập lùi quá xa sẽ làm bảo hành
  // bắt đầu sai, có thể hết hạn ngay. Đơn cũ không có lịch sử trạng thái thì bỏ qua.
  async function assertAcceptanceDate(repo, requestId, acceptanceDate) {
    if (!acceptanceDate) return;
    const finishedAt = await repo.finishedAt(requestId, FINISHED_STATUSES);
    if (finishedAt && toVnClock(acceptanceDate).ymd < toVnClock(new Date(finishedAt)).ymd) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid acceptance record.', [{
        field: 'acceptance_date', message: `Acceptance date cannot be before the repair was finished (${toVnClock(new Date(finishedAt)).ymd}).`,
      }]);
    }
  }

  function logWarranty(requestId, warranty) {
    if (warranty) log.operation('UPDATE', 'service_request', { action: 'warranty_started', serviceRequestId: toId(requestId) });
  }

  async function finishedRequest(repo, requestId) {
    const request = await requestOr404(repo, requestId, { forUpdate: true });
    if (!FINISHED_STATUSES.includes(request.request_status)) {
      throw new AppError(409, 'REQUEST_NOT_FINISHED', 'Records can only be created after the repair is finished.');
    }
    return request;
  }

  async function assertReferenceFree(repo, reference, exceptId = null) {
    if (await repo.findActiveInvoiceByReference(reference, exceptId)) {
      throw new AppError(409, 'INVOICE_REFERENCE_EXISTS', 'Another active invoice already uses this reference.');
    }
  }

  return {
    // GET /office/requests/:id/acceptance-records
    async listAcceptances(rawId) {
      const { id } = parseOrThrow(requestParamsSchema, { id: String(rawId ?? '') }, 'Invalid request ID.', 'id');
      const repo = repository();
      await requestOr404(repo, id);
      return { items: (await repo.listAcceptances(id)).map(toAcceptance) };
    },

    // POST /office/requests/:id/acceptance-records
    async createAcceptance(staffId, rawId, input) {
      const { id } = parseOrThrow(requestParamsSchema, { id: String(rawId ?? '') }, 'Invalid request ID.', 'id');
      const data = parseOrThrow(createAcceptanceSchema, input ?? {}, 'Invalid acceptance record.', 'body');
      const { record, warranty } = await transaction(async (client) => {
        const repo = repository(client);
        const request = await finishedRequest(repo, id);
        await assertAcceptanceDate(repo, id, data.acceptance_date ? new Date(data.acceptance_date) : null);
        const inserted = await repo.insertAcceptance({
          request_id: id, recorded_by: staffId,
          acceptance_outcome: data.acceptance_outcome,
          customer_confirmation_method: data.customer_confirmation_method,
          ...(data.acceptance_date ? { acceptance_date: new Date(data.acceptance_date) } : {}),
          notes: clean(data.notes),
        });
        return { record: inserted, warranty: await startWarranty(repo, request, inserted) };
      });
      log.operation('CREATE', 'acceptance_record', { acceptanceId: toId(record.acceptance_id), serviceRequestId: toId(id) });
      logWarranty(id, warranty);
      return { acceptance_record: toAcceptance(record), warranty_started: warranty };
    },

    // PATCH /office/requests/:id/acceptance-records/:recordId
    async updateAcceptance(rawId, rawRecordId, input) {
      const { id, recordId } = parseOrThrow(acceptanceParamsSchema, { id: String(rawId ?? ''), recordId: String(rawRecordId ?? '') }, 'Invalid ID.', 'id');
      const data = parseOrThrow(updateAcceptanceSchema, input ?? {}, 'Invalid acceptance record.', 'body');
      const { record, warranty } = await transaction(async (client) => {
        const repo = repository(client);
        const request = await requestOr404(repo, id, { forUpdate: true });
        const found = await repo.findAcceptance(recordId, id, { forUpdate: true });
        if (!found) throw new AppError(404, 'ACCEPTANCE_RECORD_NOT_FOUND', 'Acceptance record not found for this request.');
        const fields = pickDefined(data);
        if (fields.acceptance_date) fields.acceptance_date = new Date(fields.acceptance_date);
        // Kiểm tra ngày sẽ dùng: ngày mới gửi lên, hoặc ngày đang lưu khi biên bản vừa đổi sang PASSED
        // (lúc đó startWarranty lấy ngày này làm ngày bắt đầu bảo hành).
        const becomesPassed = fields.acceptance_outcome === 'PASSED' && found.acceptance_outcome !== 'PASSED';
        await assertAcceptanceDate(repo, id, fields.acceptance_date
          ?? (becomesPassed && found.acceptance_date ? new Date(found.acceptance_date) : null));
        const updated = await repo.updateAcceptance(found.acceptance_id, fields);
        // Sửa FAILED -> PASSED cũng bắt đầu bảo hành (nếu đơn chưa có).
        return { record: updated, warranty: await startWarranty(repo, request, updated) };
      });
      log.operation('UPDATE', 'acceptance_record', { acceptanceId: toId(record.acceptance_id), serviceRequestId: toId(id) });
      logWarranty(id, warranty);
      return { acceptance_record: toAcceptance(record), warranty_started: warranty };
    },

    // GET /office/requests/:id/invoices
    async listInvoices(rawId) {
      const { id } = parseOrThrow(requestParamsSchema, { id: String(rawId ?? '') }, 'Invalid request ID.', 'id');
      const repo = repository();
      await requestOr404(repo, id);
      return { items: (await repo.listInvoices(id)).map(toInvoice) };
    },

    // POST /office/requests/:id/invoices — số tiền lấy từ chứng từ văn phòng nhập, server không tự tính.
    async createInvoice(staffId, rawId, input) {
      const { id } = parseOrThrow(requestParamsSchema, { id: String(rawId ?? '') }, 'Invalid request ID.', 'id');
      const data = parseOrThrow(createInvoiceSchema, input ?? {}, 'Invalid invoice.', 'body');
      const invoice = await transaction(async (client) => {
        const repo = repository(client);
        await finishedRequest(repo, id);
        await assertReferenceFree(repo, data.invoice_reference);
        return repo.insertInvoice({
          request_id: id, recorded_by: staffId,
          invoice_reference: data.invoice_reference,
          invoice_amount: data.invoice_amount,
          ...(data.issued_date ? { issued_date: data.issued_date } : {}),
          notes: clean(data.notes),
        });
      });
      log.operation('CREATE', 'invoice_record', { invoiceId: toId(invoice.invoice_id), serviceRequestId: toId(id) });
      return { invoice: toInvoice(invoice) };
    },

    // PATCH /office/requests/:id/invoices/:invoiceId — sửa thông tin / đổi trạng thái (ISSUED, PAID, CANCELLED).
    // Hóa đơn đã hủy không sửa được nữa (xuất hóa đơn mới thay thế).
    async updateInvoice(rawId, rawInvoiceId, input) {
      const { id, invoiceId } = parseOrThrow(invoiceParamsSchema, { id: String(rawId ?? ''), invoiceId: String(rawInvoiceId ?? '') }, 'Invalid ID.', 'id');
      const data = parseOrThrow(updateInvoiceSchema, input ?? {}, 'Invalid invoice.', 'body');
      const invoice = await transaction(async (client) => {
        const repo = repository(client);
        const found = await repo.findInvoice(invoiceId, id, { forUpdate: true });
        if (!found) throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found for this request.');
        if (found.invoice_status === 'CANCELLED') {
          throw new AppError(409, 'INVOICE_CANCELLED', 'A cancelled invoice cannot be changed; issue a new invoice instead.');
        }
        const fields = pickDefined(data);
        const reference = fields.invoice_reference ?? found.invoice_reference;
        if ((fields.invoice_status ?? found.invoice_status) !== 'CANCELLED') await assertReferenceFree(repo, reference, found.invoice_id);
        return repo.updateInvoice(found.invoice_id, fields);
      });
      log.operation('UPDATE', 'invoice_record', { invoiceId: toId(invoice.invoice_id), serviceRequestId: toId(id), status: invoice.invoice_status });
      return { invoice: toInvoice(invoice) };
    },
  };
}
