import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeOrNull } from '../../shared/utils/security.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { workNotices } from '../notifications/work-notices.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createCashHandoversRepository, ACTIVE_HANDOVER_STATUSES } from './cash-handovers.repository.js';
import { pageMeta } from '../../shared/utils/response.js';
import {
  submitHandoverSchema, confirmHandoverSchema, rejectHandoverSchema,
  technicianListQuerySchema, officeListQuerySchema,
} from './cash-handovers.validator.js';

// log: logger con gắn nhãn 'CashHandovers'.
const log = logger.child('CashHandovers');

// Định dạng số tiền kiểu "1.500.000đ" cho nội dung thông báo.
const vnd = (n) => `${Math.round(n).toLocaleString('vi-VN')}đ`;
// Tổng tiền của đợt = cộng các khoản tiền mặt đã ghi nhận (không phải công thức giá).
const sumAmounts = (payments) => payments.reduce((s, p) => s + Number(p.amount ?? 0), 0);
// Nối thêm một dòng vào ghi chú cũ (bỏ qua phần rỗng).
const appendNote = (old, line) => [old, line].filter(Boolean).join('\n');

// Một khoản tiền mặt (payment) dạng trả cho FE.
const toCashItem = (p) => ({
  payment_id: toId(p.payment_id),
  request_id: toId(p.request_id),
  request_code: p.request?.request_code ?? null,
  amount: Number(p.amount),
  paid_at: toIsoTimestamp(p.paid_at),
});

// Đợt bàn giao dạng trả cho FE: thông tin thợ, các khoản tiền (theo payment_id) và tổng tiền.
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
  const base = createBaseService({ transaction, repository });
  // Khóa đợt bàn giao và bắt buộc đang SUBMITTED (404 nếu không có, 409 nếu đã xử lý).
  // Lưu ý: phải gọi trong transaction để khóa dòng có tác dụng.
  async function lockSubmitted(repo, rawId) {
    const { id } = base.parseIds({ id: rawId }, 'ID phiếu bàn giao tiền mặt không hợp lệ.');
    const handover = base.orNotFound(await repo.findHandover(id, { forUpdate: true }), 'HANDOVER_NOT_FOUND', 'Không tìm thấy phiếu bàn giao tiền mặt.');
    if (handover.handover_status !== 'SUBMITTED') {
      throw new AppError(409, 'HANDOVER_NOT_PENDING', 'Phiếu bàn giao tiền mặt này đã được xử lý.');
    }
    return handover;
  }

  return {
    // GET /technician/handovers/pending — tiền mặt thợ đang giữ, chưa bàn giao.
    async listPendingCash(technicianId) {
      const items = (await base.repository().listUnhandedCash(technicianId)).map(toCashItem);
      return { items, total_amount: sumAmounts(items) };
    },

    // GET /technician/handovers — các đợt bàn giao của chính thợ.
    async listMine(technicianId, query) {
      const q = base.parseQuery(technicianListQuerySchema, query);
      const { rows, count } = await base.repository().listHandovers({ technicianId, status: q.status, limit: q.limit, offset: (q.page - 1) * q.limit });
      return { items: rows.map(toHandover), pagination: pageMeta(q, count) };
    },

    // POST /technician/handovers — chỉ nộp khoản tiền mặt CHÍNH THỢ đã xác nhận nhận, chưa nằm trong đợt còn hiệu lực.
    async submit(technicianId, input) {
      const data = parseOrThrow(submitHandoverSchema, input ?? {}, 'Phiếu bàn giao tiền mặt không hợp lệ.', 'body');
      const ids = data.payment_ids;
      const handover = await base.inTransaction(async (repo, client) => {
        const payments = await repo.lockPayments(ids);
        const own = (p) => p.payment_method === 'CASH' && p.payment_status === 'CONFIRMED' && String(p.received_by) === String(technicianId);
        const invalid = ids.filter((pid) => !payments.some((p) => String(p.payment_id) === pid && own(p)));
        if (invalid.length) {
          throw new AppError(409, 'PAYMENT_NOT_HANDOVERABLE', 'Một số khoản thanh toán không phải tiền mặt do bạn thu và đã được xác nhận.',
            invalid.map((pid) => ({ field: 'payment_ids', message: pid })));
        }
        const existing = await repo.itemsOfPayments(ids);
        const taken = existing.filter((i) => ACTIVE_HANDOVER_STATUSES.includes(i.handover.handover_status));
        if (taken.length) {
          throw new AppError(409, 'PAYMENT_ALREADY_HANDED_OVER', 'Một số khoản thanh toán đã nằm trong phiếu bàn giao đang chờ hoặc đã xác nhận.',
            taken.map((i) => ({ field: 'payment_ids', message: String(i.payment_id) })));
        }
        await repo.releaseItems(existing);
        const created = await repo.insertHandover({ technician_id: technicianId, handover_status: 'SUBMITTED', notes: sanitizeOrNull(data.notes) }, ids);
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
      const q = base.parseQuery(officeListQuerySchema, query);
      const { rows, count } = await base.repository().listHandovers({
        technicianId: q.technician_id, status: q.status, limit: q.limit, offset: (q.page - 1) * q.limit,
      });
      return { items: rows.map(toHandover), pagination: pageMeta(q, count) };
    },

    // GET /office/handovers/:id — chi tiết một đợt bàn giao.
    async getForOffice(rawId) {
      const { id } = base.parseIds({ id: rawId }, 'ID phiếu bàn giao tiền mặt không hợp lệ.');
      const handover = base.orNotFound(await base.repository().findHandoverDetail(id), 'HANDOVER_NOT_FOUND', 'Không tìm thấy phiếu bàn giao tiền mặt.');
      return { handover: toHandover(handover) };
    },

    // POST /office/handovers/:id/confirm — văn phòng đã nhận đủ tiền.
    async confirm(staffId, rawId, input) {
      const data = parseOrThrow(confirmHandoverSchema, input ?? {}, 'Dữ liệu xác nhận không hợp lệ.', 'body');
      const handover = await base.inTransaction(async (repo, client) => {
        const found = await lockSubmitted(repo, rawId);
        await repo.updateHandover(found.handover_id, {
          handover_status: 'CONFIRMED', confirmed_by: staffId, confirmed_at: new Date(),
          notes: data.note ? appendNote(found.notes, `Văn phòng xác nhận: ${sanitizeOrNull(data.note)}`) : found.notes,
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
      const data = parseOrThrow(rejectHandoverSchema, input ?? {}, 'Dữ liệu từ chối không hợp lệ.', 'body');
      const handover = await base.inTransaction(async (repo, client) => {
        const found = await lockSubmitted(repo, rawId);
        const reason = sanitizeOrNull(data.reason);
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
