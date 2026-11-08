import { loggedService } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { createTechnicianJobsRepository } from './technician-jobs.repository.js';
import { toTechnicianJob } from './technician-jobs.mapper.js';
import {
  assignmentIdSchema,
  jobListQuerySchema,
  diagnosisSchema,
  completeVisitSchema,
  materialUsageSchema,
  submitQuotationSchema,
  locationUpdateSchema,
  onlineSchema,
  reasonSchema,
  releaseSchema,
  arriveSchema,
  verifyQrSchema,
  progressSchema,
  materialUsageParamsSchema,
  materialQuantitySchema,
} from './technician-jobs.validator.js';
import { TECH_POLICY, assessLateness, assessRelease, lockStatus, qrMatches } from './technician-jobs.policy.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';

const iso = (d) => (d ? new Date(d).toISOString() : null);
const toNum = (v) => (v == null ? null : Number(v));

// Uy tín hiện tại; chưa có dòng = mặc định 100 điểm, không khóa, ngoại tuyến.
function toReputation(rep) {
  const lock = lockStatus(rep);
  return {
    reputation_score: rep?.reputation_score ?? 100,
    is_online: Boolean(rep?.is_online),
    locked: lock.locked,
    lock_reason: lock.reason,
    locked_until: iso(rep?.locked_until),
    cancel_after_accept_count: rep?.cancel_after_accept_count ?? 0,
    late_arrival_count: rep?.late_arrival_count ?? 0,
  };
}

const toReputationEvent = (e) => ({
  event_id: toNum(e.event_id),
  request_id: toNum(e.request_id),
  assignment_id: toNum(e.assignment_id),
  event_type: e.event_type,
  severity: e.severity ?? null,
  score_delta: Number(e.score_delta),
  minutes_late: toNum(e.minutes_late),
  lock_until: iso(e.lock_until),
  reason: e.reason ?? null,
  occurred_at: iso(e.occurred_at),
});

function parseOrThrow(schema, input, message) {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', message,
      parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'body', message: i.message })));
  }
  return parsed.data;
}

const clean = (v) => (v ? sanitizeRichText(v) : null);

// Nghiệp vụ hiện trường của Thợ: xem việc, bắt đầu, chẩn đoán, lập báo giá, ghi vật tư, cập nhật GPS, báo hoàn thành.
export function createTechnicianJobsService({
  transaction = withTransaction,
  repository = createTechnicianJobsRepository,
  notifier = defaultNotifier,
} = {}) {
  // Khóa phân công và chặn IDOR: thợ chỉ thao tác trên việc ACTIVE của chính mình.
  async function lockOwnActiveJob(repo, technicianId, rawId) {
    const { id } = parseOrThrow(assignmentIdSchema, { id: rawId }, 'ID phân công không hợp lệ.');
    const job = await repo.findJob(id, { forUpdate: true });
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy công việc.');
    if (String(job.technician_id) !== String(technicianId))
      throw new AppError(403, 'FORBIDDEN', 'Công việc này không được giao cho bạn.');
    if (job.assignment_status !== 'ACTIVE')
      throw new AppError(409, 'JOB_NOT_ACTIVE', 'Công việc đã kết thúc hoặc bị hủy.');
    return job;
  }

  // visit SCHEDULED -> IN_PROGRESS, ghi started_at, đơn ASSIGNED/READY_FOR_REPAIR -> IN_PROGRESS.
  async function startVisit(repo, job, technicianId) {
    if (job.visit.visit_status !== 'SCHEDULED')
      throw new AppError(409, 'INVALID_VISIT_STATE', 'Chuyến thăm không ở trạng thái chờ bắt đầu.');
    const quotes = job.visit.request.quotations || [];
    if (quotes.some((q) => q.quotation_status === 'SENT'))
      throw new AppError(409, 'QUOTATION_PENDING', 'Khách hàng chưa duyệt báo giá trên ứng dụng, chưa thể bắt đầu.');
    await repo.updateVisit(job.visit_id, { visit_status: 'IN_PROGRESS' });
    if (!job.started_at) await repo.updateAssignment(job.assignment_id, { started_at: new Date() });
    const reqStatus = job.visit.request.request_status;
    if (reqStatus === 'ASSIGNED' || reqStatus === 'READY_FOR_REPAIR') {
      await repo.changeRequestStatus({
        requestId: job.visit.request_id, from: reqStatus, to: 'IN_PROGRESS',
        changedBy: technicianId, reason: 'Thợ check-in tại địa chỉ khách hàng',
      });
    }
  }

  // Vật tư phải thuộc lần sửa của việc này và lần sửa đang diễn ra.
  async function ownUsageInProgress(repo, job, usageId) {
    if (job.visit.visit_status !== 'IN_PROGRESS')
      throw new AppError(409, 'INVALID_VISIT_STATE', 'Chỉ sửa vật tư khi đang thực hiện công việc.');
    const usage = await repo.findMaterialUsage(usageId, job.visit_id);
    if (!usage) throw new AppError(404, 'MATERIAL_USAGE_NOT_FOUND', 'Không tìm thấy vật tư đã ghi.');
    return usage;
  }

  return loggedService({
    async listJobs(technicianId, query) {
      const f = parseOrThrow(jobListQuerySchema, query, 'Tham số không hợp lệ.');
      const result = await repository().listJobs({ technicianId, ...f });
      const total = Number(result.total);
      return {
        items: result.items.map(toTechnicianJob),
        pagination: { page: f.page, limit: f.limit, total, totalPages: Math.ceil(total / f.limit) || 1 },
      };
    },

    async getJob(technicianId, rawId) {
      const { id } = parseOrThrow(assignmentIdSchema, { id: rawId }, 'ID phân công không hợp lệ.');
      const job = await repository().findJob(id);
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy công việc.');
      if (String(job.technician_id) !== String(technicianId))
        throw new AppError(403, 'FORBIDDEN', 'Công việc này không được giao cho bạn.');
      return { job: toTechnicianJob(job) };
    },

    // Check-in tại nhà khách: visit SCHEDULED -> IN_PROGRESS, đơn ASSIGNED -> IN_PROGRESS.
    // Nếu có báo giá đang chờ khách duyệt (SENT), thợ phải chờ khách đồng ý trước khi bắt đầu.
    async startJob(technicianId, rawId) {
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        await startVisit(repo, job, technicianId);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    // ---------------- Hành trình & uy tín ----------------

    // Bật/tắt trực tuyến. Đang bị khóa (điểm < 60 hoặc trong thời gian khóa) thì không bật được.
    async setOnline(technicianId, input) {
      const { is_online: isOnline } = parseOrThrow(onlineSchema, input, 'Dữ liệu không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        if (isOnline) {
          const lock = lockStatus(await repo.findReputation(technicianId));
          if (lock.locked) throw new AppError(409, 'TECHNICIAN_LOCKED', lock.reason);
        }
        await repo.setOnline(technicianId, isOnline);
        return { reputation: toReputation(await repo.findReputation(technicianId)) };
      });
    },

    async getReputation(technicianId) {
      const repo = repository();
      const [rep, events] = await Promise.all([repo.findReputation(technicianId), repo.listReputationEvents(technicianId)]);
      return { reputation: toReputation(rep), events: events.map(toReputationEvent) };
    },

    // Từ chối đơn đang mở (trước khi nhận): đơn không hiện lại cho thợ này.
    async declineOpenRequest(technicianId, rawRequestId, input) {
      const { id: requestId } = parseOrThrow(assignmentIdSchema, { id: rawRequestId }, 'ID đơn hàng không hợp lệ.');
      const data = parseOrThrow(reasonSchema, input, 'Dữ liệu không hợp lệ.');
      const repo = repository();
      const request = await repo.findRequestStatus(requestId);
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn hàng.');
      if (request.request_status !== 'RECEIVED')
        throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'Đơn hàng không còn ở trạng thái chờ nhận.');
      await repo.insertDecline({ requestId, technicianId, reason: clean(data.reason) });
      return { request_id: Number(requestId), declined: true };
    },

    // Xuất phát đến nhà khách. Báo giá trước khi đi đang chờ khách duyệt thì chưa được đi.
    async startTravel(technicianId, rawId) {
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'SCHEDULED')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Chuyến thăm không ở trạng thái chờ xuất phát.');
        if ((job.visit.request.quotations || []).some((q) => q.quotation_status === 'SENT'))
          throw new AppError(409, 'QUOTATION_PENDING', 'Khách hàng chưa đồng ý báo giá, chưa thể xuất phát.');
        if (!job.travel_started_at) {
          await repo.updateAssignment(job.assignment_id, { travel_started_at: new Date() });
          await notifier(client).requestCustomer(job.visit.request_id, {
            type: 'TECH_ON_THE_WAY', icon: '🛵', title: `Thợ đang đến · ${job.visit.request.request_code}`,
            body: 'Thợ đã xuất phát đến địa chỉ của bạn. Mở đơn để xem vị trí thợ.',
          });
        }
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    // Đến nơi: lưu tọa độ check-in, ghi trễ giờ (trừ uy tín theo mức), rồi bắt đầu công việc như /start.
    async arrive(technicianId, rawId, input) {
      const data = parseOrThrow(arriveSchema, input, 'Toạ độ check-in không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (!job.travel_started_at)
          throw new AppError(409, 'TRAVEL_NOT_STARTED', 'Hãy bấm "Đang đến" trước khi check-in.');
        if (job.arrived_at) throw new AppError(409, 'ALREADY_ARRIVED', 'Đã check-in tại nhà khách.');
        const now = new Date();
        await repo.updateAssignment(job.assignment_id, {
          arrived_at: now,
          check_in_latitude: data.latitude,
          check_in_longitude: data.longitude,
          check_in_accuracy: data.location_accuracy,
        });
        await repo.upsertTechnicianLocation({
          technicianId, latitude: data.latitude, longitude: data.longitude, accuracy: data.location_accuracy, sharingEnabled: true,
        });

        const late = assessLateness(job.visit.scheduled_start || job.visit.request.preferred_time, now);
        if (late.tier !== 'ok') {
          // Chỉ ghi mức trễ; % bồi thường tiền cho khách do nhóm tự viết (AIAS Mức 1).
          await repo.updateRequest(job.visit.request_id, { late_minutes: late.minutesLate, late_tier: late.tier });
          await repo.insertReputationEvent({
            technician_id: technicianId, request_id: job.visit.request_id, assignment_id: job.assignment_id,
            event_type: 'LATE_ARRIVAL', severity: late.severity, score_delta: -late.points, minutes_late: late.minutesLate,
            lock_until: late.lockMs ? new Date(now.getTime() + late.lockMs) : null,
            reason: `Check-in trễ ${late.minutesLate} phút`, recorded_by: technicianId,
          });
        }
        if (job.visit.visit_status === 'SCHEDULED') await startVisit(repo, { ...job, started_at: job.started_at }, technicianId);
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'TECH_ARRIVED', icon: late.tier === 'ok' ? '🔍' : '⏰',
          title: late.tier === 'ok' ? `Thợ đã đến · ${job.visit.request.request_code}` : `Thợ đến muộn ${late.minutesLate} phút · ${job.visit.request.request_code}`,
          body: 'Thợ đã check-in tại địa chỉ của bạn và bắt đầu kiểm tra thiết bị.',
        });
        return {
          job: toTechnicianJob(await repo.findJob(job.assignment_id)),
          lateness: { minutes_late: late.minutesLate, tier: late.tier, reputation_delta: -late.points },
        };
      });
    },

    // Quét QR khách sau khi đến nơi: +1 uy tín lần đầu.
    async verifyCustomerQr(technicianId, rawId, input) {
      const { qr_code: qrCode } = parseOrThrow(verifyQrSchema, input, 'Mã QR không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (!job.arrived_at) throw new AppError(409, 'NOT_ARRIVED', 'Cần check-in tại nhà khách trước khi quét QR.');
        if (!qrMatches(qrCode, job.visit.request.contact_phone_snapshot))
          throw new AppError(400, 'QR_MISMATCH', 'Mã QR không khớp với khách hàng của đơn này.');
        const first = !job.customer_qr_verified_at;
        if (first) {
          await repo.updateAssignment(job.assignment_id, { customer_qr_verified_at: new Date() });
          await repo.insertReputationEvent({
            technician_id: technicianId, request_id: job.visit.request_id, assignment_id: job.assignment_id,
            event_type: 'CUSTOMER_QR_VERIFIED', severity: 'OK', score_delta: TECH_POLICY.qrBonus,
            reason: 'Quét QR xác nhận phục vụ tại nhà khách', recorded_by: technicianId,
          });
        }
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)), reputation_delta: first ? TECH_POLICY.qrBonus : 0 };
      });
    },

    // Trả việc sau khi đã nhận: trừ uy tín theo mức, kết thúc phân công, mở lại đơn cho thợ khác.
    async releaseJob(technicianId, rawId, input) {
      const { reason } = parseOrThrow(releaseSchema, input, 'Dữ liệu trả việc không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status === 'WORK_COMPLETED')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Công việc đã hoàn thành, không thể trả việc.');
        const now = new Date();
        const assess = assessRelease({
          assignedAt: job.assigned_at,
          scheduledStart: job.visit.scheduled_start || job.visit.request.preferred_time,
          onTheWay: Boolean(job.travel_started_at) || job.visit.visit_status === 'IN_PROGRESS',
        }, now);
        const cleanReason = clean(reason);
        // Báo khách trước khi đóng phân công (sau đó đơn mở lại cho thợ khác).
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'TECH_RELEASED', icon: '↩️', title: `Đổi thợ · ${job.visit.request.request_code}`,
          body: 'Thợ không thể tiếp tục đơn của bạn. Hệ thống đang tìm thợ khác.',
        });
        await repo.updateAssignment(job.assignment_id, {
          assignment_status: 'CANCELLED', ended_at: now, end_reason: cleanReason,
        });
        if (job.visit.visit_status === 'IN_PROGRESS') await repo.updateVisit(job.visit_id, { visit_status: 'SCHEDULED' });
        const reqStatus = job.visit.request.request_status;
        if (reqStatus !== 'RECEIVED') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id, from: reqStatus, to: 'RECEIVED',
            changedBy: technicianId, reason: `Thợ trả việc: ${cleanReason}`,
          });
        }
        await repo.insertDecline({ requestId: job.visit.request_id, technicianId, reason: cleanReason });
        await repo.insertReputationEvent({
          technician_id: technicianId, request_id: job.visit.request_id, assignment_id: job.assignment_id,
          event_type: 'CANCEL_AFTER_ACCEPT', severity: assess.severity, score_delta: -assess.points,
          lock_until: assess.lockMs ? new Date(now.getTime() + assess.lockMs) : null,
          reason: `${assess.label}: ${cleanReason}`, recorded_by: technicianId,
        });
        return {
          release: { severity: assess.severity, reputation_delta: -assess.points, label: assess.label },
          reputation: toReputation(await repo.findReputation(technicianId)),
        };
      });
    },

    // Cập nhật tiến độ % trong lúc sửa.
    async addProgress(technicianId, rawId, input) {
      const data = parseOrThrow(progressSchema, input, 'Dữ liệu tiến độ không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Cần check-in trước khi cập nhật tiến độ.');
        await repo.insertProgress({
          visitId: job.visit_id, assignmentId: job.assignment_id, recordedBy: technicianId,
          percent: data.progress_percent, note: clean(data.note),
        });
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    // Sửa số lượng / xóa vật tư đã ghi của lần sửa hiện tại.
    async updateMaterialUsage(technicianId, rawId, rawUsageId, input) {
      const { usageId } = parseOrThrow(materialUsageParamsSchema, { id: rawId, usageId: rawUsageId }, 'ID không hợp lệ.');
      const data = parseOrThrow(materialQuantitySchema, input, 'Dữ liệu vật tư không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        await ownUsageInProgress(repo, job, usageId);
        await repo.updateMaterialUsage(usageId, {
          used_quantity: data.used_quantity, ...(data.notes !== undefined ? { notes: clean(data.notes) } : {}),
        });
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    async removeMaterialUsage(technicianId, rawId, rawUsageId) {
      const { usageId } = parseOrThrow(materialUsageParamsSchema, { id: rawId, usageId: rawUsageId }, 'ID không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        await ownUsageInProgress(repo, job, usageId);
        await repo.deleteMaterialUsage(usageId);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    // Ghi chẩn đoán; nếu cần báo giá phát sinh thì chuyển đơn sang chờ báo giá.
    async submitDiagnosis(technicianId, rawId, input) {
      const data = parseOrThrow(diagnosisSchema, input, 'Dữ liệu chẩn đoán không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Cần check-in trước khi ghi chẩn đoán.');
        await repo.insertDiagnosis({
          visitId: job.visit_id, recordedBy: technicianId, symptoms: clean(data.symptoms),
          findings: clean(data.findings), recommendation: clean(data.repair_recommendation),
        });
        const reqStatus = job.visit.request.request_status;
        if (data.needs_quotation && reqStatus === 'IN_PROGRESS') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id, from: reqStatus, to: 'DIAGNOSED_PENDING_QUOTATION',
            changedBy: technicianId, reason: 'Thợ chẩn đoán có phát sinh, chờ lập báo giá',
          });
        }
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    // Lập và gửi báo giá cho khách hàng (bảng hrmss.quotation & hrmss.quotation_item).
    //  - Trước khi xuất phát (visit SCHEDULED, đơn ASSIGNED): báo giá INITIAL, khách đồng ý thì thợ mới đi.
    //  - Sau khi check-in (visit IN_PROGRESS): báo giá phát sinh, đơn chuyển chờ khách duyệt.
    async submitQuotation(technicianId, rawId, input) {
      const data = parseOrThrow(submitQuotationSchema, input, 'Dữ liệu báo giá không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        const reqStatus = job.visit.request.request_status;
        const visitStatus = job.visit.visit_status;
        const quotes = job.visit.request.quotations || [];
        const isPreVisit = visitStatus === 'SCHEDULED' && reqStatus === 'ASSIGNED';
        if (!isPreVisit && visitStatus !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Chuyến thăm không ở trạng thái được gửi báo giá.');
        if (quotes.some((q) => q.quotation_status === 'SENT'))
          throw new AppError(409, 'QUOTATION_PENDING', 'Đang có báo giá chờ khách duyệt.');
        if (isPreVisit && quotes.some((q) => q.quotation_status === 'APPROVED'))
          throw new AppError(409, 'QUOTATION_ALREADY_APPROVED', 'Khách đã đồng ý báo giá, hãy xuất phát đến nhà khách.');

        const sanitizedItems = data.items.map((it) => ({
          ...it,
          description_snapshot: clean(it.description_snapshot),
        }));
        const totalAmount = sanitizedItems.reduce(
          (sum, it) => sum + Number(it.quantity) * Number(it.unit_price),
          0
        );
        // Báo khách có báo giá chờ duyệt (tiền hiển thị theo tổng báo giá, chưa trừ ưu đãi).
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'QUOTATION_SENT', icon: '🧾', title: `Báo giá cho đơn ${job.visit.request.request_code}`,
          body: `Tổng ${Math.round(totalAmount).toLocaleString('vi-VN')}đ. Vui lòng xem và duyệt báo giá.`,
        });
        // Khách đã yêu cầu báo giá lại báo giá INITIAL -> gửi lại chính báo giá đó.
        const toRevise = isPreVisit
          ? quotes.find((q) => q.quotation_type === 'INITIAL' && q.quotation_status === 'REVISION_REQUESTED')
          : null;
        if (toRevise) {
          await repo.reviseQuotation({ quotationId: toRevise.quotation_id, totalAmount: totalAmount.toFixed(2), items: sanitizedItems });
          return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
        }

        const quotationCode = `QT-${Date.now().toString().slice(-6)}${Math.floor(100 + Math.random() * 900)}`;

        await repo.insertQuotation({
          requestId: job.visit.request_id,
          createdBy: technicianId,
          quotationCode,
          quotationType: isPreVisit ? 'INITIAL' : 'SUPPLEMENTAL',
          totalAmount: totalAmount.toFixed(2),
          items: sanitizedItems,
        });

        // Báo giá trước khi đi: giữ đơn ở ASSIGNED, khách duyệt trên app.
        if (!isPreVisit && reqStatus !== 'DIAGNOSED_PENDING_QUOTATION') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id,
            from: reqStatus,
            to: 'DIAGNOSED_PENDING_QUOTATION',
            changedBy: technicianId,
            reason: `Thợ gửi báo giá ${quotationCode} chờ khách hàng duyệt`,
          });
        }

        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    // Ghi nhận vật tư linh kiện sử dụng thực tế (bảng hrmss.material_usage)
    async recordMaterialUsage(technicianId, rawId, input) {
      const data = parseOrThrow(materialUsageSchema, input, 'Dữ liệu vật tư không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Cần check-in trước khi ghi nhận vật tư.');

        const mat = await repo.findMaterialById(data.material_id);
        if (!mat) {
          throw new AppError(404, 'MATERIAL_NOT_FOUND', 'Không tìm thấy vật tư trong danh mục.');
        }

        await repo.insertMaterialUsage({
          visitId: job.visit_id,
          materialId: data.material_id,
          recordedBy: technicianId,
          usedQuantity: data.used_quantity,
          notes: clean(data.notes),
        });

        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    // Lấy danh mục vật tư linh kiện chuẩn (bảng hrmss.material)
    async listMaterials() {
      const rows = await repository().listMaterials();
      return {
        items: rows.map((m) => ({
          material_id: Number.isSafeInteger(Number(m.material_id)) ? Number(m.material_id) : String(m.material_id),
          material_name: m.material_name,
          unit_of_measure: m.unit_of_measure,
        })),
      };
    },

    // Lấy danh sách đơn hàng mới chờ nhận (RECEIVED) trên App Thợ
    async listOpenRequests(technicianId = null) {
      const repo = repository();
      if (typeof repo.listOpenRequests !== 'function') return { items: [] };
      const rows = await repo.listOpenRequests(technicianId);
      return {
        items: rows.map((r) => ({
          request_id: Number.isSafeInteger(Number(r.request_id)) ? Number(r.request_id) : String(r.request_id),
          request_code: r.request_code,
          request_status: r.request_status,
          problem_description: r.problem_description ?? null,
          preferred_time: r.preferred_time ? new Date(r.preferred_time).toISOString() : null,
          address_text: r.service_address_snapshot,
          contact_name: r.contact_name_snapshot,
          contact_phone: r.contact_phone_snapshot,
          created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
          services: (r.items || []).map((it) => ({
            request_service_id: Number.isSafeInteger(Number(it.request_service_id)) ? Number(it.request_service_id) : String(it.request_service_id),
            service_id: Number.isSafeInteger(Number(it.service_id)) ? Number(it.service_id) : String(it.service_id),
            service_name: it.service_name_snapshot,
            selected_price: Number(it.selected_price || 0).toFixed(2),
          })),
        })),
      };
    },

    // Thợ nhận việc mới (RECEIVED -> ASSIGNED, tạo technician_assignment ACTIVE)
    async acceptOpenRequest(technicianId, rawRequestId) {
      const { id: requestId } = parseOrThrow(assignmentIdSchema, { id: rawRequestId }, 'ID đơn hàng không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        // Như app: đang bị khóa uy tín hoặc đã giữ đủ việc thì không nhận thêm.
        if (repo.findReputation) {
          const lock = lockStatus(await repo.findReputation(technicianId));
          if (lock.locked) throw new AppError(409, 'TECHNICIAN_LOCKED', lock.reason);
        }
        if (repo.countActiveJobs && await repo.countActiveJobs(technicianId) >= TECH_POLICY.maxActiveJobs) {
          throw new AppError(409, 'TOO_MANY_ACTIVE_JOBS', `Bạn đang giữ tối đa ${TECH_POLICY.maxActiveJobs} việc. Hoàn thành hoặc trả việc trước khi nhận thêm.`);
        }
        const assignmentId = await repo.acceptOpenRequest({ technicianId, requestId });
        if (!assignmentId) {
          throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'Đơn hàng không còn ở trạng thái chờ nhận hoặc đã có thợ nhận.');
        }
        const accepted = await repo.findJob(assignmentId);
        await notifier(client).requestCustomer(requestId, {
          type: 'TECH_ASSIGNED', icon: '🧑‍🔧', title: `Đã có thợ nhận đơn · ${accepted?.visit?.request?.request_code ?? ''}`.trim(),
          body: 'Thợ sẽ liên hệ và đến đúng khung giờ hẹn.',
        });
        return { job: toTechnicianJob(accepted) };
      });
    },

    // Cập nhật vị trí GPS trực tiếp của kỹ thuật viên (bảng hrmss.user_location_state)
    async updateLocation(technicianId, input) {
      const data = parseOrThrow(locationUpdateSchema, input, 'Toạ độ GPS không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const location = await repo.upsertTechnicianLocation({
          technicianId,
          latitude: data.latitude,
          longitude: data.longitude,
          accuracy: data.location_accuracy,
          sharingEnabled: data.location_sharing_enabled,
        });
        return { location };
      });
    },

    // Báo hoàn thành: visit WORK_COMPLETED, kết thúc phân công, đơn chuyển chờ văn phòng phúc tra.
    async completeJob(technicianId, rawId, input) {
      const data = parseOrThrow(completeVisitSchema, input, 'Dữ liệu hoàn thành không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Chuyến thăm chưa bắt đầu hoặc đã hoàn thành.');
        const reqStatus = job.visit.request.request_status;
        if (reqStatus === 'DIAGNOSED_PENDING_QUOTATION')
          throw new AppError(409, 'QUOTATION_PENDING', 'Báo giá phát sinh chưa được khách duyệt.');
        await repo.updateVisit(job.visit_id, {
          visit_status: 'WORK_COMPLETED', work_performed: clean(data.work_performed),
          testing_result: clean(data.testing_result), handover_result: clean(data.handover_result),
        });
        // Thợ tự xác nhận xong: ghi completed_at lần đầu; ended_at chỉ dành cho kết thúc hành chính (RP3).
        await repo.updateAssignment(job.assignment_id, {
          assignment_status: 'ENDED', completed_at: job.completed_at || new Date(),
        });
        await repo.changeRequestStatus({
          requestId: job.visit.request_id, from: reqStatus, to: 'PENDING_REVIEW',
          changedBy: technicianId, reason: 'Thợ báo hoàn thành công việc',
        });
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'JOB_COMPLETED', icon: '✅', title: `Đơn ${job.visit.request.request_code} đã hoàn thành`,
          body: 'Thợ đã báo hoàn thành. Hãy kiểm tra và đánh giá dịch vụ.',
        });
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },
  }, 'technicianJobs');
}
