import { z } from 'zod';
import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeOrNull } from '../../shared/utils/security.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { createBillingOps, AWAITING_PAYMENT_STATUSES } from '../billing/billing.service.js';
import { createBillingRepository } from '../billing/billing.repository.js';
import { createOfficeReviewsRepository } from './office-reviews.repository.js';
import { defaultDispatch } from '../dispatch/dispatch.service.js';
import { warrantyInfo } from '../customer-requests/warranty-policy.js';
import { parseOrThrow as sharedParse, isoDateTime, pageFields } from '../../shared/utils/validation.js';
import { isoOrNull } from '../../shared/utils/format.js';
import { pageMeta } from '../../shared/utils/response.js';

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
  ...pageFields(),
});

// Gia hạn lượt đến: mặc định chỉ đề nghị đang chờ duyệt.
const extensionListSchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'ALL']).default('PENDING'),
  ...pageFields(),
}).strict();
const extensionDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  // Duyệt: giờ kết thúc mới; bỏ trống = theo proposed_end của thợ.
  scheduled_end: isoDateTime.optional(),
  note: note.optional().nullable(),
}).strict()
  .refine((d) => d.decision === 'APPROVED' || (d.note && d.note.length >= 5),
    { message: 'Rejecting an extension requires a reason (at least 5 characters).', path: ['note'] })
  .refine((d) => d.decision === 'APPROVED' || d.scheduled_end === undefined,
    { message: 'scheduled_end is only allowed when approving.', path: ['scheduled_end'] });

// Parse body theo schema (input trống coi như {}); sai thì ném 400.
const parse = (schema, input, message) => sharedParse(schema, input ?? {}, message, 'body');

// Bước văn phòng của app mới: nghiệm thu biên bản thợ nộp (WF2) và thẩm định yêu cầu bảo hành (WF4).
export function createOfficeReviewsService({
  transaction = withTransaction,
  repository = createOfficeReviewsRepository,
  billing = (client) => createBillingOps(createBillingRepository(client)),
  notifier = defaultNotifier,
  // Duyệt bảo hành xong thì tự gán thợ (module dispatch).
  dispatch = defaultDispatch,
} = {}) {
  const base = createBaseService({ transaction, repository });
  // Kiểm tra id, khóa dòng đơn (FOR UPDATE); không có thì 404. Phải gọi trong transaction.
  async function lockRequest(repo, rawId) {
    const { id } = parse(idSchema, { id: rawId }, 'Invalid request ID.');
    return base.orNotFound(await repo.findRequest(id, { forUpdate: true }), 'REQUEST_NOT_FOUND', 'Request not found.');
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
        pagination: pageMeta(q, count),
      };
    },

    // POST /office/requests/:id/acceptance — văn phòng duyệt biên bản (app: officeApproveCompletion):
    // chỉ khi khách đã thanh toán đủ; ghi repair_result_review, đơn COMPLETED, cộng điểm, báo khách và thợ.
    // Lưu ý: nhận cả đơn còn ở trạng thái chờ thanh toán, miễn số tiền còn lại (billing.outstanding) = 0.
    async decideAcceptance(staffId, rawId, input) {
      const data = parse(acceptanceSchema, input, 'Invalid acceptance decision.');
      const { result, acceptance } = await base.inTransaction(async (repo, client) => {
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
        // Chưa lập biên bản PASSED (văn phòng bấm "Nghiệm thu đạt" trước): lập biên bản và bắt đầu bảo hành như
        // office-records / payOS tự nghiệm thu. Trước đây đơn COMPLETED mà không có bảo hành (thẻ hiện EXPIRED ngay).
        const acceptance = await ops.ensurePassedAcceptance(request, { recordedBy: staffId, method: 'PAPER',
          note: 'Hệ thống lập khi văn phòng bấm "Nghiệm thu đạt" (chưa có biên bản).' });
        const visit = await repo.latestVisit(request.request_id);
        if (visit) {
          await repo.insertResultReview({ visit_id: visit.visit_id, reviewed_by: staffId, review_outcome: 'APPROVED',
            review_notes: sanitizeOrNull(data.note), reviewed_at: new Date() });
        }
        await repo.changeStatus({ requestId: request.request_id, from: request.request_status, to: 'COMPLETED',
          changedBy: staffId, reason: 'Văn phòng nghiệm thu đạt' + (data.note ? `: ${sanitizeOrNull(data.note)}` : '') });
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
        return { result: { request_id: Number(request.request_id), request_status: 'COMPLETED', completion }, acceptance };
      });
      if (acceptance?.created) {
        log.operation('CREATE', 'acceptance_record', {
          action: 'auto_on_office_acceptance', acceptanceId: Number(acceptance.record.acceptance_id), serviceRequestId: result.request_id,
        });
      }
      if (acceptance?.parts > 0) log.operation('UPDATE', 'material_warranty', { action: 'activated', serviceRequestId: result.request_id, count: acceptance.parts });
      log.operation('UPDATE', 'service_request', { action: 'acceptance_approved', serviceRequestId: result.request_id });
      return result;
    },

    // POST /office/requests/:id/warranty-decision — thẩm định bảo hành (app: officeApproveWarranty).
    // Duyệt -> RECEIVED (mở cho thợ nhận như đơn thường) rồi thử tự gán thợ. Từ chối -> CANCELLED_BY_STAFF kèm lý do.
    // Lưu ý: đơn gốc đã hết bảo hành vẫn duyệt được; kết quả có warning APPROVED_OUT_OF_WARRANTY.
    async decideWarranty(staffId, rawId, input) {
      const data = parse(warrantySchema, input, 'Invalid warranty decision.');
      const result = await base.inTransaction(async (repo, client) => {
        const request = await lockRequest(repo, rawId);
        if (request.request_status !== 'WARRANTY_PENDING') {
          throw new AppError(409, 'NOT_WARRANTY_PENDING', 'The request is not awaiting warranty review.');
        }
        const reason = sanitizeOrNull(data.note);
        // Đơn gốc đã hết hạn bảo hành mà văn phòng vẫn duyệt: duyệt ngoại lệ, ghi vào nhật ký thao tác.
        // Bảo hành 2 giai đoạn: chỉ là ngoại lệ khi đã hết CẢ giai đoạn 2 (hỗ trợ thành viên); đơn cũ không có
        // giai đoạn 2 thì như trước (hết bảo hành dịch vụ).
        const original = data.decision === 'APPROVED' && request.original_request_id
          ? await repo.findRequest(request.original_request_id) : null;
        // Không có thẻ (đơn gốc không có dịch vụ bảo hành) cũng là ngoài bảo hành.
        const originalCard = warrantyInfo(original);
        const outOfWarranty = Boolean(original) && (!originalCard || originalCard.current_phase === 'EXPIRED');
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
        return {
          request_id: Number(request.request_id), request_status: data.decision === 'APPROVED' ? 'RECEIVED' : 'CANCELLED_BY_STAFF',
          ...(outOfWarranty ? { warning: 'APPROVED_OUT_OF_WARRANTY' } : {}),
        };
      });
      log.operation('UPDATE', 'service_request', {
        action: result.warning ? 'warranty_approved_out_of_warranty' : `warranty_${data.decision.toLowerCase()}`,
        serviceRequestId: result.request_id,
      });
      return result;
    },

    // GET /office/requests/extensions?status= — đề nghị gia hạn của thợ (mặc định đang chờ duyệt), mới nhất trước.
    async listExtensions(query) {
      const q = sharedParse(extensionListSchema, query ?? {}, 'Invalid parameters.', 'query');
      const statuses = q.status === 'ALL' ? null : [q.status];
      const { rows, count } = await repository().listExtensions(statuses, { limit: q.limit, offset: (q.page - 1) * q.limit });
      return {
        items: rows.map((v) => {
          const tech = v.assignments?.[0]?.technician;
          return {
            request_id: Number(v.request.request_id), request_code: v.request.request_code, request_status: v.request.request_status,
            visit_id: Number(v.visit_id), visit_number: Number(v.visit_number), visit_status: v.visit_status,
            scheduled_start: isoOrNull(v.scheduled_start), scheduled_end: isoOrNull(v.scheduled_end),
            technician: tech ? { technician_id: Number(tech.user_id), full_name: tech.profile?.full_name ?? tech.username,
              employee_code: tech.employee_code ?? null } : null,
            extension: {
              status: v.extension_status, reason: v.extension_reason, proposed_end: isoOrNull(v.proposed_end),
              requested_at: isoOrNull(v.extension_requested_at), decided_at: isoOrNull(v.extension_decided_at),
              decision_notes: v.extension_decision_notes ?? null,
            },
          };
        }),
        pagination: pageMeta(q, count),
      };
    },

    // POST /office/requests/:id/extension-decision — duyệt / từ chối đề nghị gia hạn đang chờ của đơn.
    // Duyệt: dời giờ kết thúc lượt đến (theo scheduled_end gửi lên hoặc proposed_end của thợ), ghi schedule_change_history.
    async decideExtension(staffId, rawId, input) {
      const data = parse(extensionDecisionSchema, input, 'Invalid extension decision.');
      const result = await base.inTransaction(async (repo, client) => {
        const request = await lockRequest(repo, rawId);
        const visit = await repo.pendingExtensionVisit(request.request_id);
        if (!visit) throw new AppError(409, 'NO_PENDING_EXTENSION', 'The request has no extension awaiting a decision.');
        const now = new Date();
        const notes = sanitizeOrNull(data.note);
        const assignment = await repo.activeAssignmentOfVisit(visit.visit_id);
        const notify = notifier(client);
        let newEnd = null;
        if (data.decision === 'APPROVED') {
          newEnd = data.scheduled_end ? new Date(data.scheduled_end) : visit.proposed_end ? new Date(visit.proposed_end) : null;
          if (!newEnd) {
            throw new AppError(400, 'VALIDATION_ERROR', 'Invalid extension decision.',
              [{ field: 'scheduled_end', message: 'The technician did not propose an end time; provide scheduled_end.' }]);
          }
          const notBefore = [now, visit.scheduled_start, visit.scheduled_end].filter(Boolean).map((d) => new Date(d).getTime());
          if (newEnd.getTime() <= Math.max(...notBefore)) {
            throw new AppError(400, 'VALIDATION_ERROR', 'Invalid extension decision.',
              [{ field: 'scheduled_end', message: 'The new end must be later than now and the current scheduled end.' }]);
          }
          // Ràng buộc DB: mỗi cặp giờ (cũ / mới) phải đủ cả hai đầu hoặc trống cả hai.
          const hasOld = visit.scheduled_start && visit.scheduled_end;
          await repo.insertScheduleChange({
            visit_id: visit.visit_id, assignment_id: assignment?.assignment_id ?? null, changed_by: staffId,
            old_start: hasOld ? visit.scheduled_start : null, old_end: hasOld ? visit.scheduled_end : null,
            new_start: visit.scheduled_start ?? now, new_end: newEnd,
            reason: `Gia hạn: ${visit.extension_reason}`,
          });
        }
        await repo.updateVisit(visit.visit_id, {
          ...(newEnd ? { scheduled_end: newEnd } : {}),
          extension_status: data.decision, extension_decided_by: staffId, extension_decided_at: now, extension_decision_notes: notes,
        });
        if (assignment) {
          await notify.users([assignment.technician_id], data.decision === 'APPROVED'
            ? { type: 'EXTENSION_APPROVED', icon: '⏱️', title: `Đã duyệt gia hạn đơn ${request.request_code}`,
              body: 'Văn phòng đã duyệt gia hạn. Xem giờ kết thúc mới trong chi tiết việc.' }
            : { type: 'EXTENSION_REJECTED', icon: '⚠️', title: `Không duyệt gia hạn đơn ${request.request_code}`, body: notes },
          request.request_id);
        }
        if (newEnd) {
          await notify.requestCustomer(request.request_id, {
            type: 'SCHEDULE_EXTENDED', icon: '⏱️', title: `Đơn ${request.request_code} cần thêm thời gian`,
            body: 'Kỹ thuật viên cần thêm thời gian để hoàn tất sửa chữa. Lịch hẹn đã được cập nhật.',
          });
        }
        return { request_id: Number(request.request_id), visit_id: Number(visit.visit_id), extension_status: data.decision,
          scheduled_end: isoOrNull(newEnd ?? visit.scheduled_end) };
      });
      log.operation('UPDATE', 'repair_visit', { action: `extension_${data.decision.toLowerCase()}`,
        serviceRequestId: result.request_id, visitId: result.visit_id });
      return result;
    },
  };
}
