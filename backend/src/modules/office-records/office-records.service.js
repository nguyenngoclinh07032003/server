import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeOrNull } from '../../shared/utils/security.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createOfficeRecordsRepository } from './office-records.repository.js';
import { warrantyFieldsOnAcceptance, warrantyStartYmd } from '../customer-requests/warranty-policy.js';
import { vnYmd } from '../../shared/utils/vn-date.js';
import {
  createAcceptanceSchema, updateAcceptanceSchema, createInvoiceSchema, updateInvoiceSchema,
} from './office-records.validator.js';

const log = logger.child('OfficeRecords');

// Chỉ lập biên bản / hóa đơn khi thợ đã sửa xong (chờ thanh toán, chờ nghiệm thu hoặc đã hoàn thành).
const FINISHED_STATUSES = Object.freeze(['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'COMPLETED']);

// Chỉ giữ các trường client gửi lên (PATCH); notes đã làm sạch.
const pickDefined = (data) => Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)
  .map(([k, v]) => [k, k === 'notes' ? sanitizeOrNull(v) : v]));

// Chuyển dòng acceptance_record thành dữ liệu trả về cho FE.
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

// Chuyển dòng invoice_record thành dữ liệu trả về cho FE (issued_date dạng YYYY-MM-DD, số tiền dạng number).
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

// Biên bản PASSED đầu tiên của đơn thường: ghi ngày bảo hành. Đã có thì giữ nguyên;
// đơn không có dịch vụ được bảo hành (warranty_days NULL) thì không bắt đầu gì.
// Quy tắc ngày nằm ở warrantyFieldsOnAcceptance. Dùng chung cho biên bản văn phòng lập và billing.ensurePassedAcceptance
// (payOS tự nghiệm thu, văn phòng bấm "Nghiệm thu đạt" khi chưa lập biên bản) -> mọi đường nghiệm thu bắt đầu bảo hành giống nhau.
// Biên bản PASSED cũng kích hoạt bảo hành linh kiện (material_warranty) của báo giá đã duyệt, kể cả khi dịch vụ
// không có bảo hành; bắt đầu cùng ngày nghiệm thu (VN). Bảo hành 2 giai đoạn (26/11/2026): PASSED cũng mở giai đoạn 2
// theo hạng của khách lúc này (chỉ đơn có dịch vụ được bảo hành), ghi chung một lần với ngày giai đoạn 1.
// Trả { warranty, support, parts } (parts = số linh kiện vừa kích hoạt; warranty / support null nếu không mở).
export async function startWarrantyOnAcceptance(repo, request, record) {
  const acceptedAt = record.acceptance_date ?? Date.now();
  const passed = record.acceptance_outcome === 'PASSED';
  // Repo giả của test cũ không có activateMaterialWarranties / customerLifetimePoints.
  const parts = passed
    ? (await repo.activateMaterialWarranties?.(request.request_id, warrantyStartYmd(acceptedAt))) ?? 0 : 0;
  const lifetimePoints = passed && request.customer_id ? (await repo.customerLifetimePoints?.(request.customer_id)) ?? 0 : 0;
  const { service: warranty, support, fields } = warrantyFieldsOnAcceptance(request,
    { outcome: record.acceptance_outcome, acceptedAt, lifetimePoints });
  if (fields) await repo.updateRequest(request.request_id, fields);
  return { warranty, support, parts };
}

// Biên bản nghiệm thu (SUC-089→091) và hóa đơn chứng từ (SUC-092→093) do văn phòng ghi cho đơn đã sửa xong.
// Không đổi trạng thái đơn, không tính tiền (đóng đơn vẫn qua POST /office/requests/:id/acceptance).
// Riêng biên bản PASSED đầu tiên của đơn thường: bắt đầu bảo hành (tài liệu E-Warranty 22/11/2026).
export function createOfficeRecordsService({
  transaction = withTransaction,
  repository = createOfficeRecordsRepository,
} = {}) {
  const base = createBaseService({ transaction, repository });
  // Lấy đơn, không có thì ném 404. opts.forUpdate = true để khóa dòng đơn.
  async function requestOr404(repo, requestId, opts) {
    return base.orNotFound(await repo.findRequest(requestId, opts), 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn.');
  }

  // Ngày nghiệm thu không được trước ngày đơn được sửa xong (so theo ngày giờ VN): nhập lùi quá xa sẽ làm bảo hành
  // bắt đầu sai, có thể hết hạn ngay. Đơn cũ không có lịch sử trạng thái thì bỏ qua.
  async function assertAcceptanceDate(repo, requestId, acceptanceDate) {
    if (!acceptanceDate) return;
    const finishedAt = await repo.finishedAt(requestId, FINISHED_STATUSES);
    const finishedYmd = finishedAt ? vnYmd(new Date(finishedAt)) : null;
    if (finishedYmd && vnYmd(acceptanceDate) < finishedYmd) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Biên bản nghiệm thu không hợp lệ.', [{
        field: 'acceptance_date', message: `Ngày nghiệm thu không được trước ngày sửa xong (${finishedYmd}).`,
      }]);
    }
  }

  // Ghi log khi biên bản vừa bắt đầu bảo hành dịch vụ / linh kiện (gọi sau commit).
  function logWarranty(requestId, { warranty, support, parts }) {
    if (warranty) log.operation('UPDATE', 'service_request', { action: 'warranty_started', serviceRequestId: toId(requestId) });
    if (support) log.operation('UPDATE', 'service_request', { action: 'membership_support_started', serviceRequestId: toId(requestId) });
    if (parts > 0) log.operation('UPDATE', 'material_warranty', { action: 'activated', serviceRequestId: toId(requestId), count: parts });
  }

  // Khóa đơn và bắt buộc đơn đã sửa xong (FINISHED_STATUSES), nếu không ném 409.
  // Mỗi đơn chỉ một biên bản PASSED (biên bản PASSED đầu tiên bắt đầu bảo hành); FAILED ghi bao nhiêu lần cũng được.
  // Cần sửa nội dung thì PATCH biên bản đang có. Gọi sau khi đã khóa dòng đơn nên 2 lần lập cùng lúc chạy lần lượt.
  async function assertNoOtherPassed(repo, requestId, exceptId = null) {
    if (typeof repo.listAcceptances !== 'function') return; // repo giả của test cũ
    const passed = (await repo.listAcceptances(requestId))
      .find((r) => r.acceptance_outcome === 'PASSED' && String(r.acceptance_id) !== String(exceptId));
    if (passed) {
      throw new AppError(409, 'ACCEPTANCE_ALREADY_PASSED', 'Đơn đã có biên bản nghiệm thu đạt, vui lòng cập nhật biên bản đó.',
        [{ field: 'acceptance_record_id', message: String(passed.acceptance_id) }]);
    }
  }

  async function finishedRequest(repo, requestId) {
    const request = await requestOr404(repo, requestId, { forUpdate: true });
    if (!FINISHED_STATUSES.includes(request.request_status)) {
      throw new AppError(409, 'REQUEST_NOT_FINISHED', 'Chỉ lập được biên bản nghiệm thu và hóa đơn sau khi sửa xong.');
    }
    return request;
  }

  // Chặn trùng số hóa đơn với hóa đơn khác chưa hủy (bỏ qua hóa đơn exceptId đang sửa).
  async function assertReferenceFree(repo, reference, exceptId = null) {
    if (await repo.findActiveInvoiceByReference(reference, exceptId)) {
      throw new AppError(409, 'INVOICE_REFERENCE_EXISTS', 'Số hóa đơn này đã được dùng cho một hóa đơn khác đang hiệu lực.');
    }
  }

  return {
    // GET /office/requests/:id/acceptance-records — danh sách biên bản nghiệm thu của đơn (cũ trước).
    async listAcceptances(rawId) {
      const { id } = base.parseIds({ id: rawId }, 'ID đơn không hợp lệ.');
      const repo = base.repository();
      await requestOr404(repo, id);
      return { items: (await repo.listAcceptances(id)).map(toAcceptance) };
    },

    // POST /office/requests/:id/acceptance-records — ghi biên bản mới; nếu là PASSED đầu tiên thì bắt đầu bảo hành.
    // Lưu ý: warranty_started = null khi không bắt đầu bảo hành (FAILED, đã có bảo hành, không phải đơn thường, dịch vụ không có bảo hành);
    // material_warranties_started = số linh kiện vừa kích hoạt bảo hành (0 nếu không có);
    // membership_support_started = giai đoạn 2 vừa mở { membership_tier_code, membership_support_days, membership_support_end_date } hoặc null.
    async createAcceptance(staffId, rawId, input) {
      const { id } = base.parseIds({ id: rawId }, 'ID đơn không hợp lệ.');
      const data = parseOrThrow(createAcceptanceSchema, input ?? {}, 'Biên bản nghiệm thu không hợp lệ.', 'body');
      const { record, started } = await base.inTransaction(async (repo) => {
        const request = await finishedRequest(repo, id);
        if (data.acceptance_outcome === 'PASSED') await assertNoOtherPassed(repo, id);
        await assertAcceptanceDate(repo, id, data.acceptance_date ? new Date(data.acceptance_date) : null);
        const inserted = await repo.insertAcceptance({
          request_id: id, recorded_by: staffId,
          acceptance_outcome: data.acceptance_outcome,
          customer_confirmation_method: data.customer_confirmation_method,
          ...(data.acceptance_date ? { acceptance_date: new Date(data.acceptance_date) } : {}),
          notes: sanitizeOrNull(data.notes),
        });
        return { record: inserted, started: await startWarrantyOnAcceptance(repo, request, inserted) };
      });
      log.operation('CREATE', 'acceptance_record', { acceptanceId: toId(record.acceptance_id), serviceRequestId: toId(id) });
      logWarranty(id, started);
      return { acceptance_record: toAcceptance(record), warranty_started: started.warranty,
        membership_support_started: started.support, material_warranties_started: started.parts };
    },

    // PATCH /office/requests/:id/acceptance-records/:recordId — sửa biên bản (chỉ các trường gửi lên).
    // Lưu ý: không kiểm tra lại trạng thái đơn như khi tạo; bảo hành đã bắt đầu thì giữ nguyên
    // (đổi ngày nghiệm thu hay đổi PASSED -> FAILED đều không sửa ngày bảo hành).
    async updateAcceptance(rawId, rawRecordId, input) {
      const { id, recordId } = base.parseIds({ id: rawId, recordId: rawRecordId }, 'ID không hợp lệ.');
      const data = parseOrThrow(updateAcceptanceSchema, input ?? {}, 'Biên bản nghiệm thu không hợp lệ.', 'body');
      const { record, started } = await base.inTransaction(async (repo) => {
        const request = await requestOr404(repo, id, { forUpdate: true });
        const found = base.orNotFound(await repo.findAcceptance(recordId, id, { forUpdate: true }),
          'ACCEPTANCE_RECORD_NOT_FOUND', 'Không tìm thấy biên bản nghiệm thu của đơn này.');
        const fields = pickDefined(data);
        if (fields.acceptance_date) fields.acceptance_date = new Date(fields.acceptance_date);
        // Kiểm tra ngày sẽ dùng: ngày mới gửi lên, hoặc ngày đang lưu khi biên bản vừa đổi sang PASSED
        // (lúc đó startWarrantyOnAcceptance lấy ngày này làm ngày bắt đầu bảo hành).
        const becomesPassed = fields.acceptance_outcome === 'PASSED' && found.acceptance_outcome !== 'PASSED';
        if (becomesPassed) await assertNoOtherPassed(repo, id, found.acceptance_id);
        await assertAcceptanceDate(repo, id, fields.acceptance_date
          ?? (becomesPassed && found.acceptance_date ? new Date(found.acceptance_date) : null));
        const updated = await repo.updateAcceptance(found.acceptance_id, fields);
        // Sửa FAILED -> PASSED cũng bắt đầu bảo hành (nếu đơn chưa có).
        return { record: updated, started: await startWarrantyOnAcceptance(repo, request, updated) };
      });
      log.operation('UPDATE', 'acceptance_record', { acceptanceId: toId(record.acceptance_id), serviceRequestId: toId(id) });
      logWarranty(id, started);
      return { acceptance_record: toAcceptance(record), warranty_started: started.warranty,
        membership_support_started: started.support, material_warranties_started: started.parts };
    },

    // GET /office/requests/:id/invoices — danh sách hóa đơn chứng từ của đơn (cũ trước).
    async listInvoices(rawId) {
      const { id } = base.parseIds({ id: rawId }, 'ID đơn không hợp lệ.');
      const repo = base.repository();
      await requestOr404(repo, id);
      return { items: (await repo.listInvoices(id)).map(toInvoice) };
    },

    // POST /office/requests/:id/invoices — số tiền lấy từ chứng từ văn phòng nhập, server không tự tính.
    async createInvoice(staffId, rawId, input) {
      const { id } = base.parseIds({ id: rawId }, 'ID đơn không hợp lệ.');
      const data = parseOrThrow(createInvoiceSchema, input ?? {}, 'Hóa đơn không hợp lệ.', 'body');
      const invoice = await base.inTransaction(async (repo) => {
        await finishedRequest(repo, id);
        await assertReferenceFree(repo, data.invoice_reference);
        return repo.insertInvoice({
          request_id: id, recorded_by: staffId,
          invoice_reference: data.invoice_reference,
          invoice_amount: data.invoice_amount,
          ...(data.issued_date ? { issued_date: data.issued_date } : {}),
          notes: sanitizeOrNull(data.notes),
        });
      });
      log.operation('CREATE', 'invoice_record', { invoiceId: toId(invoice.invoice_id), serviceRequestId: toId(id) });
      return { invoice: toInvoice(invoice) };
    },

    // PATCH /office/requests/:id/invoices/:invoiceId — sửa thông tin / đổi trạng thái (ISSUED, PAID, CANCELLED).
    // Hóa đơn đã hủy không sửa được nữa (xuất hóa đơn mới thay thế).
    async updateInvoice(rawId, rawInvoiceId, input) {
      const { id, invoiceId } = base.parseIds({ id: rawId, invoiceId: rawInvoiceId }, 'ID không hợp lệ.');
      const data = parseOrThrow(updateInvoiceSchema, input ?? {}, 'Hóa đơn không hợp lệ.', 'body');
      const invoice = await base.inTransaction(async (repo) => {
        const found = base.orNotFound(await repo.findInvoice(invoiceId, id, { forUpdate: true }),
          'INVOICE_NOT_FOUND', 'Không tìm thấy hóa đơn của đơn này.');
        if (found.invoice_status === 'CANCELLED') {
          throw new AppError(409, 'INVOICE_CANCELLED', 'Không thể sửa hóa đơn đã hủy, vui lòng xuất hóa đơn mới.');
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
