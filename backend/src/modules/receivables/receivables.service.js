import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { toId } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createBillingOps, AWAITING_PAYMENT_STATUSES } from '../billing/billing.service.js';
import { createBillingRepository } from '../billing/billing.repository.js';
import { createReceivablesRepository } from './receivables.repository.js';
import { listReceivablesSchema, followUpSchema } from './receivables.validator.js';
import { diffDaysYmd, vnYmd, ymdOf } from '../../shared/utils/vn-date.js';

const log = logger.child('Receivables');

// Làm sạch văn bản người dùng nhập; rỗng -> null.
const clean = (v) => (v ? sanitizeRichText(v) : null);

// Công nợ phải thu (SUC-099→103): đơn đã sửa xong còn thiếu tiền, hạn trả, nhật ký nhắc nợ.
// Số tiền còn nợ lấy từ billing.outstanding (công thức tiền AIAS mức 1, không tính lại ở đây).
export function createReceivablesService({
  transaction = withTransaction,
  repository = createReceivablesRepository,
  billing = (client) => createBillingOps(createBillingRepository(client)),
  today = () => vnYmd(),
} = {}) {
  const base = createBaseService({ transaction, repository });

  // Quá hạn khi còn nợ và hạn trả đã qua (theo ngày Việt Nam). Chưa có hạn -> không quá hạn.
  function dueState(dueDate, remaining) {
    const due = ymdOf(dueDate);
    const late = due && remaining > 0 ? Math.max(0, diffDaysYmd(due, today())) : 0;
    return { payment_due_date: due, is_overdue: late > 0, overdue_days: late };
  }

  // Ghép đơn + số tiền + lần nhắc nợ gần nhất thành một dòng công nợ trả cho FE.
  // due: kết quả dueState đã tính (danh sách truyền vào để không tính lại).
  function toItem(row, amounts, lastFollowUp, due = dueState(row.payment_due_date, amounts.remaining)) {
    return {
      request_id: toId(row.request_id), request_code: row.request_code, request_type: row.request_type,
      request_status: row.request_status,
      customer_id: toId(row.customer_id), customer_user_id: toId(row.customer?.user_id),
      customer_name: row.customer?.customer_name ?? row.contact_name_snapshot, contact_phone: row.contact_phone_snapshot,
      amount_due: amounts.amount_due, paid_amount: amounts.paid, remaining_amount: amounts.remaining,
      ...due,
      last_follow_up: lastFollowUp ? {
        follow_up_at: lastFollowUp.follow_up_at, collection_outcome: lastFollowUp.collection_outcome,
        promised_payment_date: ymdOf(lastFollowUp.promised_payment_date),
      } : null,
      updated_at: row.updated_at,
    };
  }

  // Nhật ký nhắc nợ của một đơn, kèm tên người ghi.
  async function loadFollowUps(repo, requestId) {
    const rows = await repo.listFollowUps(requestId);
    const names = new Map((await repo.userNames([...new Set(rows.map((r) => r.recorded_by))]))
      .map((u) => [String(u.user_id), u.full_name]));
    return rows.map((r) => ({
      follow_up_id: toId(r.follow_up_id), follow_up_at: r.follow_up_at,
      recorded_by: toId(r.recorded_by), recorded_by_name: names.get(String(r.recorded_by)) ?? null,
      collection_outcome: r.collection_outcome, payment_commitment: r.payment_commitment,
      promised_payment_date: ymdOf(r.promised_payment_date), notes: r.notes,
    }));
  }

  // Kiểm tra ID rồi lấy đơn; không có -> 404 REQUEST_NOT_FOUND.
  async function findOrThrow(repo, rawId, opts) {
    const { id } = base.parseIds({ id: rawId }, 'Invalid request ID.');
    return base.orNotFound(await repo.findRequest(id, opts), 'REQUEST_NOT_FOUND', 'Request not found.');
  }

  return {
    // GET /office/receivables — đơn chờ thanh toán còn nợ; quá hạn lên đầu, rồi hạn gần nhất.
    async list(query) {
      const q = parseOrThrow(listReceivablesSchema, query ?? {}, 'Invalid parameters.', 'query');
      const repo = base.repository();
      const rows = await repo.listRequests({ statuses: q.status ? [q.status] : AWAITING_PAYMENT_STATUSES, search: q.search });
      // Số tiền của cả danh sách tính một lượt (3 truy vấn), không truy vấn riêng từng đơn.
      const amountsBy = await billing().outstandingMany(rows.map((r) => r.request_id));
      const owing = [];
      for (const row of rows) {
        const amounts = amountsBy.get(String(row.request_id));
        if (amounts?.remaining > 0) owing.push({ row, amounts, due: dueState(row.payment_due_date, amounts.remaining) });
      }
      const filtered = q.overdue ? owing.filter((o) => o.due.is_overdue === (q.overdue === 'true')) : owing;
      filtered.sort((a, b) => (b.due.overdue_days - a.due.overdue_days)
        || String(a.due.payment_due_date ?? '9999').localeCompare(String(b.due.payment_due_date ?? '9999'))
        || Number(a.row.request_id) - Number(b.row.request_id));
      const page = filtered.slice((q.page - 1) * q.limit, q.page * q.limit);
      // Nhắc nợ đã sắp mới nhất trước: giữ dòng đầu tiên của mỗi đơn.
      const latest = new Map();
      for (const f of await repo.latestFollowUps(page.map((o) => o.row.request_id))) {
        if (!latest.has(String(f.request_id))) latest.set(String(f.request_id), f);
      }
      return {
        items: page.map((o) => toItem(o.row, o.amounts, latest.get(String(o.row.request_id)), o.due)),
        summary: { overdue_count: owing.filter((o) => o.due.is_overdue).length },
        pagination: { page: q.page, limit: q.limit, total: filtered.length },
      };
    },

    // GET /office/receivables/:id — số còn nợ, hạn trả và toàn bộ nhật ký nhắc nợ (đơn đã trả đủ vẫn xem được lịch sử).
    async get(rawId) {
      const repo = base.repository();
      const request = await findOrThrow(repo, rawId);
      const [amounts, followUps] = await Promise.all([
        billing().outstanding(request.request_id), loadFollowUps(repo, request.request_id),
      ]);
      const { last_follow_up: _unused, ...item } = toItem(request, amounts, null);
      return { ...item, follow_ups: followUps };
    },

    // POST /office/receivables/:id/follow-ups — ghi một lần nhắc nợ; kèm payment_due_date thì đổi hạn trả.
    async addFollowUp(staffId, rawId, input) {
      const data = parseOrThrow(followUpSchema, input ?? {}, 'Invalid follow-up.', 'body');
      const result = await base.inTransaction(async (repo, client) => {
        const request = await findOrThrow(repo, rawId, { forUpdate: true });
        const { remaining } = AWAITING_PAYMENT_STATUSES.includes(request.request_status)
          ? await billing(client).outstanding(request.request_id) : { remaining: 0 };
        if (remaining <= 0) throw new AppError(409, 'NOT_RECEIVABLE', 'The request has no outstanding balance.');
        if (data.payment_due_date) await repo.updateRequest(request.request_id, { payment_due_date: data.payment_due_date });
        const created = await repo.insertFollowUp({
          request_id: request.request_id, recorded_by: staffId, follow_up_at: new Date(),
          collection_outcome: clean(data.collection_outcome), payment_commitment: clean(data.payment_commitment),
          promised_payment_date: data.promised_payment_date ?? null, notes: clean(data.notes),
        });
        return {
          follow_up_id: toId(created.follow_up_id), request_id: toId(request.request_id),
          ...dueState(data.payment_due_date ?? request.payment_due_date, remaining),
        };
      });
      log.operation('CREATE', 'receivable_follow_up', { followUpId: result.follow_up_id, serviceRequestId: result.request_id });
      if (data.payment_due_date) log.operation('UPDATE', 'service_request', { action: 'payment_due_date', serviceRequestId: result.request_id });
      return result;
    },
  };
}
