import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { workNotices } from '../notifications/work-notices.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createCashHandoversRepository, ACTIVE_HANDOVER_STATUSES } from './cash-handovers.repository.js';
import {
  handoverParamsSchema, submitHandoverSchema, confirmHandoverSchema, rejectHandoverSchema,
  technicianListQuerySchema, officeListQuerySchema,
} from './cash-handovers.validator.js';

// log: logger con gắn nhãn 'CashHandovers'.
const log = logger.child('CashHandovers');

// clean: lọc bỏ thẻ HTML/XSS khỏi ghi chú; vnd: định dạng số tiền sang chuỗi "100.000đ".
const clean = (v) => (v ? sanitizeRichText(v) : null);
const vnd = (n) => `${Math.round(n).toLocaleString('vi-VN')}đ`;
// Tổng tiền của đợt = cộng các khoản tiền mặt đã ghi nhận (không phải công thức giá).
const sumAmounts = (payments) => payments.reduce((s, p) => s + Number(p.amount ?? 0), 0);
// appendNote: nối thêm dòng ghi chú mới xuống cuối ghi chú cũ (bỏ qua dòng rỗng).
const appendNote = (old, line) => [old, line].filter(Boolean).join('\n');

// toCashItem: map 1 khoản thanh toán tiền mặt sang DTO gọn trả cho màn danh sách tiền mặt chờ nộp / chi tiết phiếu.
const toCashItem = (p) => ({
  payment_id: toId(p.payment_id),
  request_id: toId(p.request_id),
  request_code: p.request?.request_code ?? null,
  amount: Number(p.amount),
  paid_at: toIsoTimestamp(p.paid_at),
});

// toHandover: map bản ghi collection_handover kèm thông tin thợ, tổng tiền và danh sách khoản tiền mặt con.
const toHandover = (h) => {
  const payments = (h.items || []).map((i) => i.payment).filter(Boolean)
    .sort((a, b) => Number(a.payment_id) - Number(b.payment_id));
  return {
    handover_id: toId(h.handover_id),
    handover_status: h.handover_status,
    technician: h.technician
      ? { user_id: toId(h.technician.user_id), full_name: h.technician.profile?.full_name ?? h.technician.username }
      : { user_id: toId(h.technician_id), full_name: null },
    submitted_at: toIsoTimestamp(h.submitted_at),
    confirmed_at: toIsoTimestamp(h.confirmed_at),
    confirmed_by: h.confirmed_by == null ? null : toId(h.confirmed_by),
    notes: h.notes ?? null,
    total_amount: sumAmounts(payments),
    items: payments.map(toCashItem),
  };
};

// Bàn giao tiền mặt thợ thu (RP3 UC-10, mục 9.3): thợ gom các khoản tiền mặt đã nhận thành một đợt nộp,
// văn phòng đếm tiền rồi xác nhận hoặc từ chối. Đợt bị từ chối: thợ chọn lại các khoản đó trong đợt mới.
export function createCashHandoversService({
  transaction = withTransaction,
  repository = createCashHandoversRepository,
  notifier = defaultNotifier,
  realtime = realtimeHub,
} = {}) {
  // lockSubmitted: khóa dòng phiếu bàn giao (FOR UPDATE) và kiểm tra đang ở trạng thái SUBMITTED trước khi duyệt/từ chối.
  async function lockSubmitted(repo, rawId) {
    const { id } = parseOrThrow(handoverParamsSchema, { id: String(rawId ?? '') }, 'Invalid handover ID.', 'id');
    const handover = await repo.findHandover(id, { forUpdate: true });
    if (!handover) throw new AppError(404, 'HANDOVER_NOT_FOUND', 'Handover not found.');
    if (handover.handover_status !== 'SUBMITTED') {
      throw new AppError(409, 'HANDOVER_NOT_PENDING', 'This handover has already been processed.');
    }
    return handover;
  }

  return {
    // GET /technician/handovers/pending — tiền mặt thợ đang giữ, chưa bàn giao.
    async listPendingCash(technicianId) {
      const items = (await repository().listUnhandedCash(technicianId)).map(toCashItem);
      return { items, total_amount: sumAmounts(items) };
    },

    // GET /technician/handovers — các đợt bàn giao của chính thợ.
    async listMine(technicianId, query) {
      const q = parseOrThrow(technicianListQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const { rows, count } = await repository().listHandovers({ technicianId, status: q.status, limit: q.limit, offset: (q.page - 1) * q.limit });
      return { items: rows.map(toHandover), pagination: { page: q.page, limit: q.limit, total: count } };
    },

    // POST /technician/handovers — chỉ nộp khoản tiền mặt CHÍNH THỢ đã xác nhận nhận, chưa nằm trong đợt còn hiệu lực.
    async submit(technicianId, input) {
      const data = parseOrThrow(submitHandoverSchema, input ?? {}, 'Invalid handover.', 'body');
      const ids = data.payment_ids;
      const handover = await transaction(async (client) => {
        const repo = repository(client);
        const payments = await repo.lockPayments(ids);
        const own = (p) => p.payment_method === 'CASH' && p.payment_status === 'CONFIRMED' && String(p.received_by) === String(technicianId);
        const invalid = ids.filter((pid) => !payments.some((p) => String(p.payment_id) === pid && own(p)));
        if (invalid.length) {
          throw new AppError(409, 'PAYMENT_NOT_HANDOVERABLE', 'Some payments are not confirmed cash collected by you.',
            invalid.map((pid) => ({ field: 'payment_ids', message: pid })));
        }
        const existing = await repo.itemsOfPayments(ids);
        const taken = existing.filter((i) => ACTIVE_HANDOVER_STATUSES.includes(i.handover.handover_status));
        if (taken.length) {
          throw new AppError(409, 'PAYMENT_ALREADY_HANDED_OVER', 'Some payments are already in a pending or confirmed handover.',
            taken.map((i) => ({ field: 'payment_ids', message: String(i.payment_id) })));
        }
        await repo.releaseItems(existing);
        const created = await repo.insertHandover({ technician_id: technicianId, handover_status: 'SUBMITTED', notes: clean(data.notes) }, ids);
        realtime.toOffice('handover:updated', { handover_id: toId(created.handover_id), handover_status: 'SUBMITTED' }, client);
        const detail = await repo.findHandoverDetail(created.handover_id);
        // Báo văn phòng (người có request.manage) có phiếu mới chờ xác nhận.
        await notifier(client).permission(PERMISSIONS.REQUEST_MANAGE,
          workNotices.handoverSubmitted(toId(created.handover_id), toHandover(detail).total_amount), { except: technicianId });
        return detail;
      });
      log.operation('CREATE', 'collection_handover', { handoverId: toId(handover.handover_id), payments: ids.length });
      return { handover: toHandover(handover) };
    },

    // GET /office/handovers — văn phòng xem các đợt bàn giao (mặc định mọi trạng thái, mới nhất trước).
    async listForOffice(query) {
      const q = parseOrThrow(officeListQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const { rows, count } = await repository().listHandovers({
        technicianId: q.technician_id, status: q.status, limit: q.limit, offset: (q.page - 1) * q.limit,
      });
      return { items: rows.map(toHandover), pagination: { page: q.page, limit: q.limit, total: count } };
    },

    // GET /office/handovers/:id
    async getForOffice(rawId) {
      const { id } = parseOrThrow(handoverParamsSchema, { id: String(rawId ?? '') }, 'Invalid handover ID.', 'id');
      const handover = await repository().findHandoverDetail(id);
      if (!handover) throw new AppError(404, 'HANDOVER_NOT_FOUND', 'Handover not found.');
      return { handover: toHandover(handover) };
    },

    // POST /office/handovers/:id/confirm — văn phòng đã nhận đủ tiền.
    async confirm(staffId, rawId, input) {
      const data = parseOrThrow(confirmHandoverSchema, input ?? {}, 'Invalid confirmation.', 'body');
      const handover = await transaction(async (client) => {
        const repo = repository(client);
        const found = await lockSubmitted(repo, rawId);
        await repo.updateHandover(found.handover_id, {
          handover_status: 'CONFIRMED', confirmed_by: staffId, confirmed_at: new Date(),
          notes: data.note ? appendNote(found.notes, `Văn phòng xác nhận: ${clean(data.note)}`) : found.notes,
        });
        const detail = await repo.findHandoverDetail(found.handover_id);
        await notifier(client).users([found.technician_id], {
          type: 'HANDOVER_CONFIRMED', icon: '💵', title: `Văn phòng đã nhận tiền bàn giao #${found.handover_id}`,
          body: `Đã xác nhận ${vnd(toHandover(detail).total_amount)} tiền mặt bạn nộp.`,
        });
        realtime.toOffice('handover:updated', { handover_id: toId(found.handover_id), handover_status: 'CONFIRMED' }, client);
        return detail;
      });
      log.operation('UPDATE', 'collection_handover', { handoverId: toId(handover.handover_id), action: 'confirm' });
      return { handover: toHandover(handover) };
    },

    // POST /office/handovers/:id/reject — thiếu / sai tiền: thợ nộp lại các khoản này trong đợt mới.
    async reject(staffId, rawId, input) {
      const data = parseOrThrow(rejectHandoverSchema, input ?? {}, 'Invalid rejection.', 'body');
      const handover = await transaction(async (client) => {
        const repo = repository(client);
        const found = await lockSubmitted(repo, rawId);
        const reason = clean(data.reason);
        await repo.updateHandover(found.handover_id, {
          handover_status: 'REJECTED', confirmed_by: staffId, confirmed_at: new Date(),
          notes: appendNote(found.notes, `Văn phòng từ chối: ${reason}`),
        });
        await notifier(client).users([found.technician_id], {
          type: 'HANDOVER_REJECTED', icon: '⚠️', title: `Văn phòng từ chối bàn giao #${found.handover_id}`,
          body: `Lý do: ${reason}. Vui lòng kiểm tra và nộp lại.`,
        });
        realtime.toOffice('handover:updated', { handover_id: toId(found.handover_id), handover_status: 'REJECTED' }, client);
        return repo.findHandoverDetail(found.handover_id);
      });
      log.operation('UPDATE', 'collection_handover', { handoverId: toId(handover.handover_id), action: 'reject' });
      return { handover: toHandover(handover) };
    },
  };
}
