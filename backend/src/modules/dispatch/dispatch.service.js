import { z } from 'zod';
import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { toId } from '../../shared/utils/format.js';
import { withTransaction } from '../../db/transaction.js';
import { TECH_POLICY } from '../technician-jobs/technician-jobs.policy.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
import { createDispatchRepository } from './dispatch.repository.js';
import { rankCandidates, INELIGIBLE } from './dispatch.policy.js';
import { createSystemSettingsRepository } from '../system-settings/system-settings.repository.js';
import { isAutoAssignEnabled } from '../system-settings/system-settings.service.js';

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
// context: transaction của nơi gọi, để rời phòng realtime của thợ cũ chỉ sau khi commit.
// settings: đọc cờ dispatch.auto_assign_enabled (bảng system_setting). Không truyền = luôn tự động (hành vi cũ, dùng trong test).
export function createDispatchOps({ repo, notify, hub = realtimeHub, context, settings = null }) {
  async function notifyAssigned(request, technicianId) {
    await notify.users([technicianId], {
      type: 'JOB_ASSIGNED', icon: '🧰', title: `Việc mới được giao · ${request.request_code}`,
      body: 'Bạn được giao một đơn mới. Mở app để xem giờ hẹn và địa chỉ.',
    }, request.request_id);
    await notify.requestCustomer(request.request_id, techAssignedNotice(request.request_code));
  }

  const candidates = async (requestId, options) => rankCandidates(await repo.candidateRows(requestId), options);

  const ops = {
    candidates,

    async autoAssign(requestId, { actorId }) {
      const request = await repo.findRequest(requestId, { forUpdate: true });
      if (!request || request.request_status !== 'RECEIVED') return { assigned: false, opened_to_market: false };
      // Tắt tự động bắn đơn: không gán, KHÔNG mở cho thợ tự nhận; báo người điều phối gán tay ngay.
      if (settings && !(await isAutoAssignEnabled(settings))) {
        await notify.users(await repo.dispatcherIds(), {
          type: 'REQUEST_NEEDS_DISPATCH', icon: '📋', title: `Đơn chờ phân công · ${request.request_code}`,
          body: 'Tự động bắn đơn đang tắt. Vui lòng chọn thợ cho đơn này.',
        }, request.request_id);
        return { assigned: false, opened_to_market: false, auto_assign_disabled: true };
      }
      const ranked = await candidates(requestId);
      for (const c of ranked.filter((x) => x.eligible)) {
        await repo.lockTechnician(c.technician_id);
        if (await repo.countActiveJobs(c.technician_id) >= TECH_POLICY.maxActiveJobs) continue;
        // Trùng giờ tính lại SAU khi khóa thợ: lượt gán song song có thể vừa giao cho thợ này đơn trùng khung giờ.
        const fresh = (await candidates(requestId)).find((x) => String(x.technician_id) === String(c.technician_id));
        if (fresh?.reasons.includes(INELIGIBLE.TIME_CONFLICT)) continue;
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

    // Thợ có nhận được đơn không (đã khóa theo thợ để đếm số việc đúng). null = không phải thợ đang hoạt động;
    // [] = được; còn lại là lý do. ignore: lý do văn phòng được bỏ qua (mặc định: thợ từng từ chối đơn).
    async eligibility(requestId, technicianId, { ignore = [INELIGIBLE.DECLINED] } = {}) {
      // Khóa theo thợ TRƯỚC khi tính trùng giờ: 2 văn phòng giao cùng thợ cho 2 đơn trùng giờ cùng lúc thì lượt sau thấy lượt trước.
      await repo.lockTechnician(technicianId);
      const candidate = (await candidates(requestId, { ignore })).find((c) => String(c.technician_id) === String(technicianId));
      if (!candidate) return null;
      const reasons = candidate.reasons.filter((r) => !ignore.includes(r));
      if (await repo.countActiveJobs(technicianId) >= TECH_POLICY.maxActiveJobs && !reasons.includes(INELIGIBLE.MAX_ACTIVE_JOBS)) {
        reasons.push(INELIGIBLE.MAX_ACTIVE_JOBS);
      }
      return reasons;
    },

    // Văn phòng gán đơn cho 1 thợ (đã kiểm tra eligibility). Trả assignment_id, null nếu đơn vừa có người nhận.
    async assign(request, technicianId, { staffId, from = 'RECEIVED', note = 'Văn phòng phân công', reason = 'Văn phòng phân công thợ' }) {
      const assignmentId = await repo.createAssignment({
        requestId: request.request_id, technicianId, assignedBy: staffId, source: 'MANAGER', changedBy: staffId, note, reason, from,
      });
      if (assignmentId) await notifyAssigned(request, technicianId);
      return assignmentId;
    },

    // Phân công đang chạy của đơn (kèm travel_started_at, visit.visit_status) hoặc null.
    activeAssignment: (requestId) => repo.findActiveAssignment(requestId),

    // Khách vừa đổi giờ hẹn của đơn đã có thợ: thợ không trùng lịch ở giờ mới thì giữ, báo giờ mới;
    // trùng lịch thì trả đơn về RECEIVED và tự gán thợ khác. Trả { kept, reassigned }.
    async afterReschedule(requestId, { actorId, timeText }) {
      const request = await repo.findRequest(requestId);
      const current = await repo.findActiveAssignment(requestId);
      if (!current) return { kept: false, reassigned: false };
      const self = (await candidates(requestId)).find((c) => String(c.technician_id) === String(current.technician_id));
      if (self && !self.reasons.includes(INELIGIBLE.TIME_CONFLICT)) {
        await notify.users([current.technician_id], {
          type: 'JOB_RESCHEDULED', icon: '🕒', title: `Khách đổi giờ hẹn · ${request.request_code}`,
          body: `Giờ hẹn mới: ${timeText}.`,
        }, requestId);
        return { kept: true, reassigned: false };
      }
      await repo.endAssignment(current.assignment_id, 'Khách đổi giờ hẹn, thợ trùng lịch');
      hub.leaveRequest(current.technician_id, requestId, context);
      await repo.reopen(requestId, { changedBy: actorId, reason: 'Khách đổi giờ hẹn, thợ cũ trùng lịch nên phân lại thợ' });
      await notify.users([current.technician_id], {
        type: 'JOB_REASSIGNED', icon: '↩️', title: `Đơn ${request.request_code} đã chuyển cho thợ khác`,
        body: `Khách đổi giờ hẹn sang ${timeText}, trùng lịch của bạn. Bạn không cần đến nữa.`,
      }, requestId);
      const again = await ops.autoAssign(requestId, { actorId });
      return { kept: false, reassigned: again.assigned };
    },
  };
  return ops;
}

export const defaultDispatch = (client) => createDispatchOps({
  repo: createDispatchRepository(client), notify: defaultNotifier(client), context: client,
  settings: createSystemSettingsRepository(client),
});
// Dùng trong test: không gán, không mở chợ việc.
export const noopDispatch = () => ({
  async autoAssign() { return { assigned: false, opened_to_market: false }; },
  async activeAssignment() { return null; },
  async afterReschedule() { return { kept: true, reassigned: false }; },
});

// API văn phòng: xem thợ phù hợp cho 1 đơn, gán / đổi thợ.
export function createDispatchService({
  transaction = withTransaction,
  repository = createDispatchRepository,
  notifier = defaultNotifier,
  hub = realtimeHub,
  settings = createSystemSettingsRepository,
} = {}) {
  const parseId = (raw) => parseOrThrow(idSchema, { id: String(raw ?? '') }, 'Invalid request ID.', 'params').id;
  const opsFor = (client) => createDispatchOps({ repo: repository(client), notify: notifier(client), hub, context: client, settings: settings(client) });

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

        const reasons = await dispatch.eligibility(requestId, technicianId);
        if (!reasons) throw new AppError(404, 'TECHNICIAN_NOT_FOUND', 'Active technician not found.');
        if (reasons.length) {
          throw new AppError(409, 'TECHNICIAN_NOT_ELIGIBLE', 'The technician cannot take this request.',
            reasons.map((r) => ({ field: 'technician_id', message: r })));
        }

        if (previous) {
          await repo.endAssignment(previous.assignment_id, 'Văn phòng đổi thợ');
          hub.leaveRequest(previous.technician_id, request.request_id, client);
          await notifier(client).users([previous.technician_id], {
            type: 'JOB_REASSIGNED', icon: '↩️', title: `Đơn ${request.request_code} đã chuyển cho thợ khác`,
            body: 'Văn phòng đã đổi thợ cho đơn này. Bạn không cần đến nữa.',
          }, request.request_id);
        }
        const assignmentId = await dispatch.assign(request, technicianId, { staffId, from: previous ? 'ASSIGNED' : 'RECEIVED' });
        if (!assignmentId) throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'The request was just taken by another technician.');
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
