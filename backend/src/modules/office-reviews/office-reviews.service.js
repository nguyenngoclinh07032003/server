import { z } from 'zod';
import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { createBillingOps, AWAITING_PAYMENT_STATUSES } from '../billing/billing.service.js';
import { createBillingRepository } from '../billing/billing.repository.js';
import { createOfficeReviewsRepository } from './office-reviews.repository.js';
import { defaultDispatch } from '../dispatch/dispatch.service.js';

const log = logger.child('OfficeReviews');

const idSchema = z.object({ id: z.coerce.number().int().positive() });
const note = z.string().trim().max(1000, 'Note must be at most 1000 characters.');
// Nghiệm thu: chỉ có "đạt" (app: officeApproveCompletion). Khắc phục sau khi xong: POST /office/requests/:id/rework.
const acceptanceSchema = z.object({ decision: z.literal('APPROVED'), note: note.optional().nullable() }).strict();
const warrantySchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: note.optional().nullable(),
}).strict().refine((d) => d.decision === 'APPROVED' || (d.note && d.note.length >= 5),
  { message: 'Rejecting a warranty requires a reason (at least 5 characters).', path: ['note'] });
// Hàng chờ văn phòng: chờ nghiệm thu (đã trả đủ), chờ thẩm định bảo hành; lọc thêm được đơn đang chờ khách trả tiền.
const QUEUE_DEFAULT = ['READY_FOR_ACCEPTANCE', 'PENDING_REVIEW', 'WARRANTY_PENDING'];
const queueSchema = z.object({
  status: z.enum([...QUEUE_DEFAULT, 'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

function parse(schema, input, message) {
  const r = schema.safeParse(input ?? {});
  if (!r.success) {
    throw new AppError(400, 'VALIDATION_ERROR', message,
      r.error.issues.map((i) => ({ field: i.path.join('.') || 'body', message: i.message })));
  }
  return r.data;
}
const clean = (v) => (v ? sanitizeRichText(v) : null);

// Bước văn phòng của app mới: nghiệm thu biên bản thợ nộp (WF2) và thẩm định yêu cầu bảo hành (WF4).
export function createOfficeReviewsService({
  transaction = withTransaction,
  repository = createOfficeReviewsRepository,
  billing = (client) => createBillingOps(createBillingRepository(client)),
  notifier = defaultNotifier,
  // Duyệt bảo hành xong thì tự gán thợ (module dispatch).
  dispatch = defaultDispatch,
} = {}) {
  async function lockRequest(repo, rawId) {
    const { id } = parse(idSchema, { id: rawId }, 'Invalid request ID.');
    const request = await repo.findRequest(id, { forUpdate: true });
    if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
    return request;
  }

  return {
    // GET /office/requests?status= — hàng chờ văn phòng (mặc định: chờ nghiệm thu + chờ thẩm định bảo hành).
    async listQueue(query) {
      const q = parse(queueSchema, query, 'Invalid parameters.');
      const statuses = q.status ? [q.status] : QUEUE_DEFAULT;
      const { rows, count } = await repository().listQueue(statuses, { limit: q.limit, offset: (q.page - 1) * q.limit });
      return {
        items: rows.map((r) => ({
          request_id: Number(r.request_id), request_code: r.request_code, request_type: r.request_type,
          request_status: r.request_status, original_request_id: r.original_request_id == null ? null : Number(r.original_request_id),
          customer_name: r.customer?.customer_name ?? r.contact_name_snapshot, address_text: r.service_address_snapshot,
          problem_description: r.problem_description, created_at: r.created_at, updated_at: r.updated_at,
        })),
        pagination: { page: q.page, limit: q.limit, total: count },
      };
    },

    // POST /office/requests/:id/acceptance — văn phòng duyệt biên bản (app: officeApproveCompletion):
    // chỉ khi khách đã thanh toán đủ; ghi repair_result_review, đơn COMPLETED, bắt đầu bảo hành, cộng điểm, báo khách và thợ.
    async decideAcceptance(staffId, rawId, input) {
      const data = parse(acceptanceSchema, input, 'Invalid acceptance decision.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const request = await lockRequest(repo, rawId);
        if (!['READY_FOR_ACCEPTANCE', ...AWAITING_PAYMENT_STATUSES].includes(request.request_status)) {
          throw new AppError(409, 'NOT_PENDING_REVIEW', 'The request is not awaiting acceptance.');
        }
        const ops = billing(client);
        const { remaining } = await ops.outstanding(request.request_id);
        if (remaining > 0) {
          throw new AppError(409, 'PAYMENT_REQUIRED', 'The customer has not paid in full yet; accept the request after payment.',
            [{ field: 'remaining_amount', message: String(remaining) }]);
        }
        const visit = await repo.latestVisit(request.request_id);
        if (visit) {
          await repo.insertResultReview({ visit_id: visit.visit_id, reviewed_by: staffId, review_outcome: 'APPROVED',
            review_notes: clean(data.note), reviewed_at: new Date() });
        }
        await repo.changeStatus({ requestId: request.request_id, from: request.request_status, to: 'COMPLETED',
          changedBy: staffId, reason: 'Văn phòng nghiệm thu đạt' + (data.note ? `: ${clean(data.note)}` : '') });
        const completion = await ops.onCompleted(request.request_id, staffId);
        const notify = notifier(client);
        await notify.requestCustomer(request.request_id, {
          type: 'REQUEST_COMPLETED', icon: '✅', title: `Văn phòng đã nghiệm thu đơn ${request.request_code}`,
          body: completion.points_awarded > 0
            ? `Dịch vụ hoàn tất. Bạn được cộng ${completion.points_awarded} điểm. Đánh giá để nhận thêm 20 điểm!`
            : 'Dịch vụ hoàn tất. Cảm ơn bạn đã tin tưởng HRMSS.',
        });
        const technicianId = visit ? await repo.technicianOfVisit(visit.visit_id) : null;
        if (technicianId) {
          await notify.users([technicianId], {
            type: 'ACCEPTANCE_APPROVED', icon: '🎉', title: `Văn phòng đã duyệt nghiệm thu đơn ${request.request_code}`,
            body: 'Biên bản đạt chuẩn chất lượng HRMSS. Ca sửa chữa đã hoàn tất!',
          }, request.request_id);
        }
        return { request_id: Number(request.request_id), request_status: 'COMPLETED', completion };
      });
      log.operation('UPDATE', 'service_request', { action: 'acceptance_approved', serviceRequestId: result.request_id });
      return result;
    },

    // POST /office/requests/:id/warranty-decision — thẩm định bảo hành (app: officeApproveWarranty).
    // Duyệt -> RECEIVED (mở cho thợ nhận như đơn thường). Từ chối -> CANCELLED_BY_STAFF kèm lý do.
    async decideWarranty(staffId, rawId, input) {
      const data = parse(warrantySchema, input, 'Invalid warranty decision.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const request = await lockRequest(repo, rawId);
        if (request.request_status !== 'WARRANTY_PENDING') {
          throw new AppError(409, 'NOT_WARRANTY_PENDING', 'The request is not awaiting warranty review.');
        }
        const reason = clean(data.note);
        if (data.decision === 'APPROVED') {
          await repo.changeStatus({ requestId: request.request_id, from: 'WARRANTY_PENDING', to: 'RECEIVED', changedBy: staffId,
            reason: 'Văn phòng duyệt hồ sơ bảo hành' + (reason ? `: ${reason}` : '') });
          await notifier(client).requestCustomer(request.request_id, {
            type: 'WARRANTY_APPROVED', icon: '🛡️', title: `Văn phòng đã duyệt bảo hành ${request.request_code}`,
            body: 'Hồ sơ bảo hành hợp lệ. Kỹ thuật viên sẽ sớm tiếp nhận đơn của bạn.',
          });
          await dispatch(client).autoAssign(request.request_id, { actorId: staffId });
        } else {
          await repo.changeStatus({ requestId: request.request_id, from: 'WARRANTY_PENDING', to: 'CANCELLED_BY_STAFF',
            changedBy: staffId, reason: `Từ chối bảo hành: ${reason}` });
          await repo.cancelScheduledVisits(request.request_id);
          await notifier(client).requestCustomer(request.request_id, {
            type: 'WARRANTY_REJECTED', icon: '⚠️', title: `Yêu cầu bảo hành ${request.request_code} không được duyệt`,
            body: reason,
          });
        }
        return { request_id: Number(request.request_id), request_status: data.decision === 'APPROVED' ? 'RECEIVED' : 'CANCELLED_BY_STAFF' };
      });
      log.operation('UPDATE', 'service_request', { action: `warranty_${data.decision.toLowerCase()}`, serviceRequestId: result.request_id });
      return result;
    },
  };
}
