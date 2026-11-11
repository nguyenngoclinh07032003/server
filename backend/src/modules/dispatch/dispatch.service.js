import { z } from 'zod';
import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { toId } from '../../shared/utils/format.js';
import { withTransaction } from '../../db/transaction.js';
import { TECH_POLICY } from '../technician-jobs/technician-jobs.policy.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { createDispatchRepository } from './dispatch.repository.js';
import { rankCandidates, INELIGIBLE } from './dispatch.policy.js';

const log = logger.child('Dispatch');

const idSchema = z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.') });
const assignSchema = z.object({
  technician_id: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,18}$/)]).transform(String),
}).strict();

// Thông báo cho khách khi đơn đã có thợ (hệ thống / văn phòng gán, hoặc thợ tự nhận).
export const techAssignedNotice = (requestCode) => ({
  type: 'TECH_ASSIGNED', icon: '🧑‍🔧', title: `Đã có thợ nhận đơn · ${requestCode ?? ''}`.trim(),
  body: 'Thợ sẽ liên hệ và đến đúng khung giờ hẹn.',
});

/**
 * Phân việc trong transaction của nơi gọi (đặt đơn, thợ trả việc, văn phòng duyệt bảo hành).
 * autoAssign: chọn thợ đủ điều kiện điểm cao nhất (thợ khách chỉ định được ưu tiên) và gán thẳng;
 * không có ai -> mở đơn cho thợ tự nhận và báo các thợ đúng chuyên môn đang nhận việc.
 */
export function createDispatchOps({ repo, notify }) {
  async function notifyAssigned(request, technicianId) {
    await notify.users([technicianId], {
      type: 'JOB_ASSIGNED', icon: '🧰', title: `Việc mới được giao · ${request.request_code}`,
      body: 'Bạn được giao một đơn mới. Mở app để xem giờ hẹn và địa chỉ.',
    }, request.request_id);
    await notify.requestCustomer(request.request_id, techAssignedNotice(request.request_code));
  }

  const candidates = async (requestId, options) => rankCandidates(await repo.candidateRows(requestId), options);

  return {
    candidates,

    async autoAssign(requestId, { actorId }) {
      const request = await repo.findRequest(requestId, { forUpdate: true });
      if (!request || request.request_status !== 'RECEIVED') return { assigned: false, opened_to_market: false };
      const ranked = await candidates(requestId);
      for (const c of ranked.filter((x) => x.eligible)) {
        await repo.lockTechnician(c.technician_id);
        if (await repo.countActiveJobs(c.technician_id) >= TECH_POLICY.maxActiveJobs) continue;
        const assignmentId = await repo.createAssignment({
          requestId, technicianId: c.technician_id, assignedBy: c.technician_id, source: 'SYSTEM', changedBy: actorId,
          note: 'Hệ thống tự động phân việc', reason: c.preferred ? 'Hệ thống gán thợ khách chỉ định' : 'Hệ thống tự động phân việc',
        });
        if (!assignmentId) return { assigned: false, opened_to_market: false };
        await notifyAssigned(request, c.technician_id);
        return { assigned: true, opened_to_market: false, technician_id: toId(c.technician_id), assignment_id: toId(assignmentId), preferred: c.preferred };
      }
      await repo.openToMarket(requestId);
      const market = ranked.filter((c) => !c.reasons.some((r) => [INELIGIBLE.NOT_ACCEPTING_JOBS, INELIGIBLE.SPECIALTY_MISMATCH, INELIGIBLE.DECLINED].includes(r)));
      await notify.users(market.map((c) => c.technician_id), {
        type: 'NEW_OPEN_REQUEST', icon: '📢', title: `Có đơn mới cần thợ · ${request.request_code}`,
        body: 'Đơn đang chờ thợ nhận. Mở danh sách việc mới để xem.',
      }, request.request_id);
      return { assigned: false, opened_to_market: true };
    },

    notifyAssigned,
  };
}

export const defaultDispatch = (client) => createDispatchOps({ repo: createDispatchRepository(client), notify: defaultNotifier(client) });
// Dùng trong test: không gán, không mở chợ việc.
export const noopDispatch = () => ({ async autoAssign() { return { assigned: false, opened_to_market: false }; } });

// API văn phòng: xem thợ phù hợp cho 1 đơn, gán / đổi thợ.
export function createDispatchService({
  transaction = withTransaction,
  repository = createDispatchRepository,
  notifier = defaultNotifier,
} = {}) {
  const parseId = (raw) => parseOrThrow(idSchema, { id: String(raw ?? '') }, 'Invalid request ID.', 'params').id;
  const opsFor = (client) => createDispatchOps({ repo: repository(client), notify: notifier(client) });

  return {
    async listCandidates(rawRequestId) {
      const requestId = parseId(rawRequestId);
      const request = await repository().findRequest(requestId);
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
      const candidates = await opsFor().candidates(requestId);
      return {
        request_id: toId(request.request_id),
        request_status: request.request_status,
        candidates: candidates.map(({ last_assigned_at: _omit, ...c }) => ({ ...c, technician_id: toId(c.technician_id) })),
      };
    },

    // RECEIVED -> gán; ASSIGNED mà thợ cũ chưa xuất phát -> đổi thợ. Văn phòng được bỏ qua việc thợ từng từ chối đơn.
    async assignTechnician(staffId, rawRequestId, input) {
      const requestId = parseId(rawRequestId);
      const { technician_id: technicianId } = parseOrThrow(assignSchema, input, 'Invalid assignment data.', 'body');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const dispatch = opsFor(client);
        const request = await repo.findRequest(requestId, { forUpdate: true });
        if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');

        let previous = null;
        if (request.request_status === 'ASSIGNED') {
          previous = await repo.findActiveAssignment(requestId);
          if (previous && String(previous.technician_id) === technicianId) {
            throw new AppError(409, 'ALREADY_ASSIGNED', 'This technician is already assigned to the request.');
          }
          if (previous && (previous.travel_started_at || previous.visit.visit_status !== 'SCHEDULED')) {
            throw new AppError(409, 'CANNOT_REASSIGN', 'The technician has already departed or started; the job cannot be reassigned.');
          }
        } else if (request.request_status !== 'RECEIVED') {
          throw new AppError(409, 'INVALID_REQUEST_STATE', 'Only requests awaiting a technician or not yet started can be assigned.');
        }

        const candidate = (await dispatch.candidates(requestId, { ignore: [INELIGIBLE.DECLINED] }))
          .find((c) => String(c.technician_id) === technicianId);
        if (!candidate) throw new AppError(404, 'TECHNICIAN_NOT_FOUND', 'Active technician not found.');
        await repo.lockTechnician(technicianId);
        const reasons = candidate.reasons.filter((r) => r !== INELIGIBLE.DECLINED);
        if (await repo.countActiveJobs(technicianId) >= TECH_POLICY.maxActiveJobs && !reasons.includes(INELIGIBLE.MAX_ACTIVE_JOBS)) {
          reasons.push(INELIGIBLE.MAX_ACTIVE_JOBS);
        }
        if (reasons.length) {
          throw new AppError(409, 'TECHNICIAN_NOT_ELIGIBLE', 'The technician cannot take this request.',
            reasons.map((r) => ({ field: 'technician_id', message: r })));
        }

        if (previous) {
          await repo.endAssignment(previous.assignment_id, 'Văn phòng đổi thợ');
          await notifier(client).users([previous.technician_id], {
            type: 'JOB_REASSIGNED', icon: '↩️', title: `Đơn ${request.request_code} đã chuyển cho thợ khác`,
            body: 'Văn phòng đã đổi thợ cho đơn này. Bạn không cần đến nữa.',
          }, request.request_id);
        }
        const assignmentId = await repo.createAssignment({
          requestId, technicianId, assignedBy: staffId, source: 'MANAGER', changedBy: staffId,
          note: 'Văn phòng phân công', reason: 'Văn phòng phân công thợ', from: previous ? 'ASSIGNED' : 'RECEIVED',
        });
        if (!assignmentId) throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'The request was just taken by another technician.');
        await dispatch.notifyAssigned(request, technicianId);
        return {
          request_id: toId(request.request_id), request_status: 'ASSIGNED', assignment_id: toId(assignmentId),
          technician_id: toId(technicianId), assignment_source: 'MANAGER', reassigned: Boolean(previous),
        };
      });
      log.operation('CREATE', 'technician_assignment', { action: result.reassigned ? 'office_reassign' : 'office_assign', serviceRequestId: result.request_id, assignmentId: result.assignment_id });
      return result;
    },
  };
}
