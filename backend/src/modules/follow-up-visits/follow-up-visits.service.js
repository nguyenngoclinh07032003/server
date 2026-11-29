import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeOrNull } from '../../shared/utils/security.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { defaultDispatch } from '../dispatch/dispatch.service.js';
import { INELIGIBLE } from '../dispatch/dispatch.policy.js';
import { createFollowUpVisitsRepository } from './follow-up-visits.repository.js';
import { defaultWorkingDays, noopWorkingDays } from '../holidays/holidays.service.js';
import { MAX_WINDOW_MS, scheduleFollowUpSchema, rescheduleFollowUpSchema } from './follow-up-visits.validator.js';

const log = logger.child('FollowUpVisits');

// Đơn đang sửa dở mới xếp được lượt tái khám. Đơn đang chờ khách duyệt báo giá phát sinh: đợi khách quyết định trước.
// Trạng thái đơn GIỮ NGUYÊN trong lúc chờ tái khám (không về ASSIGNED, để khách không hủy / sửa đơn như đơn chưa làm).
const FOLLOW_UP_STATUSES = Object.freeze(['IN_PROGRESS', 'READY_FOR_REPAIR']);

// Định dạng thời điểm theo giờ VN để ghép vào nội dung thông báo.
const formatVnTime = (d) => new Date(d).toLocaleString('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric',
});
// So sánh hai mốc thời gian theo mili-giây (chấp nhận Date hoặc chuỗi).
const sameTime = (a, b) => new Date(a).getTime() === new Date(b).getTime();

// Kiểm tra khung giờ tái khám: bắt đầu ở tương lai, kết thúc sau bắt đầu và dài tối đa 12 giờ; sai thì ném 400.
function checkWindow(start, end, now) {
  const issue = (field, message) => new AppError(400, 'VALIDATION_ERROR', 'Invalid follow-up schedule.', [{ field, message }]);
  if (start <= now) throw issue('scheduled_start', 'The follow-up visit must start in the future.');
  if (end <= start || end - start > MAX_WINDOW_MS) throw issue('scheduled_end', 'End time must be after start time (window of at most 12 hours).');
}

// Thợ không nhận được lượt này -> 404 / 409 kèm lý do như khi văn phòng giao thợ (dispatch.eligibility).
// reasons = null nghĩa là không tìm thấy thợ đang hoạt động; mảng rỗng = đủ điều kiện.
function assertEligible(reasons) {
  if (!reasons) throw new AppError(404, 'TECHNICIAN_NOT_FOUND', 'Active technician not found.');
  if (reasons.length) {
    throw new AppError(409, 'TECHNICIAN_NOT_ELIGIBLE', 'The technician cannot take this follow-up visit.',
      reasons.map((r) => ({ field: 'technician_id', message: r })));
  }
}

// Lượt tái khám (RP3 5.2.1, SUC-076 → 078): thợ đã ghi cần tái khám (POST /technician/jobs/:id/follow-up)
// -> văn phòng xếp lượt đến mới, giao thợ, đổi giờ / đổi thợ khi lượt đó chưa bắt đầu.
export function createFollowUpVisitsService({
  transaction = withTransaction,
  repository = createFollowUpVisitsRepository,
  notifier = defaultNotifier,
  dispatch = defaultDispatch,
  realtime = realtimeHub,
  now = () => new Date(),
  // Chặn xếp lịch tái khám Chủ nhật / ngày lễ (văn phòng được vượt bằng allow_non_working_day); repository giả -> không chặn.
  workingDays = repository === createFollowUpVisitsRepository ? defaultWorkingDays : noopWorkingDays,
} = {}) {
  const base = createBaseService({ transaction, repository });
  // Kiểm tra id, khóa dòng đơn (FOR UPDATE) và chặn nếu đơn không ở trạng thái đang sửa.
  // Lưu ý: chỉ khóa được khi repo đang chạy trong transaction.
  async function lockRequest(repo, rawId) {
    const { id } = base.parseIds({ id: rawId }, 'Invalid request ID.');
    const request = base.orNotFound(await repo.findRequest(id, { forUpdate: true }), 'REQUEST_NOT_FOUND', 'Request not found.');
    if (request.request_status === 'DIAGNOSED_PENDING_QUOTATION') {
      throw new AppError(409, 'QUOTATION_PENDING', 'The customer has not decided on the additional quotation yet.');
    }
    if (!FOLLOW_UP_STATUSES.includes(request.request_status)) {
      throw new AppError(409, 'INVALID_REQUEST_STATE', 'Only a request under repair can have a follow-up visit.');
    }
    return request;
  }

  // Rút gọn lượt đến thành dữ liệu trả về cho FE.
  const visitView = (v) => ({
    visit_id: toId(v.visit_id), visit_number: toId(v.visit_number), visit_status: v.visit_status,
    scheduled_start: toIsoTimestamp(v.scheduled_start), scheduled_end: toIsoTimestamp(v.scheduled_end),
  });

  return {
    // POST /office/requests/:id/follow-up-visit — đóng lượt đến đang dở, tạo lượt mới và giao thợ.
    // Lưu ý: bỏ trống technician_id = giao lại thợ của lượt trước; xét điều kiện thợ SAU khi đã kết thúc phân công cũ
    // (để thợ cũ không bị tính trùng giờ với chính mình). Thông báo chỉ gửi đi sau khi commit.
    async scheduleFollowUp(staffId, rawId, input) {
      const data = parseOrThrow(scheduleFollowUpSchema, input ?? {}, 'Invalid follow-up schedule.');
      const start = new Date(data.scheduled_start);
      const end = new Date(data.scheduled_end);
      const at = now();
      checkWindow(start, end, at);
      const result = await base.inTransaction(async (repo, client) => {
        await workingDays(client).assertBookable(start, { allowOverride: data.allow_non_working_day === true, field: 'scheduled_start' });
        await workingDays(client).assertBookingWindow(start, { allowOverride: data.allow_outside_booking_window === true, field: 'scheduled_start', now: at });
        const request = await lockRequest(repo, rawId);
        const visit = await repo.latestVisit(request.request_id);
        if (!visit || visit.visit_status !== 'IN_PROGRESS' || !visit.follow_up_reason) {
          throw new AppError(409, 'FOLLOW_UP_NOT_REQUESTED', 'The technician has not requested a follow-up visit for the current visit.');
        }
        if (visit.extension_status === 'PENDING') {
          throw new AppError(409, 'EXTENSION_PENDING', 'Decide the pending extension request of the current visit first.');
        }
        const current = await repo.activeAssignmentOfVisit(visit.visit_id);
        const technicianId = data.technician_id ?? (current ? String(current.technician_id) : null);
        if (!technicianId) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid follow-up schedule.', [{ field: 'technician_id', message: 'Select a technician.' }]);
        }

        // Đóng lượt đang dở: thợ xong phần việc của lượt này.
        await repo.updateVisit(visit.visit_id, { visit_status: 'WORK_COMPLETED' });
        if (current) await repo.updateAssignment(current.assignment_id, { assignment_status: 'ENDED', completed_at: at, end_reason: 'Hẹn tái khám' });
        // Thợ phụ của lượt cũ cũng xong phần mình; lượt tái khám chỉ mang theo thợ chính (văn phòng thêm thợ phụ nếu cần).
        await repo.endSupportsOfVisit(visit.visit_id, at);
        // Giờ hẹn của đơn = giờ tái khám: app khách hiện đúng lịch, xét trùng giờ / tự gán lại thợ theo giờ mới.
        await repo.updateRequest(request.request_id, { preferred_time: start, preferred_time_end: end });
        const next = await repo.insertVisit({
          request_id: request.request_id, visit_number: Number(visit.visit_number) + 1, visit_status: 'SCHEDULED',
          scheduled_start: start, scheduled_end: end, remaining_work: visit.remaining_work ?? null,
        });

        // partial: thợ chính có thể chỉ phủ một phần danh mục của đơn (phần còn lại do thợ phụ).
        assertEligible(await dispatch(client).eligibility(request.request_id, technicianId, { partial: true }));
        const assignment = await repo.insertAssignment({
          visit_id: next.visit_id, technician_id: technicianId, assigned_by: staffId, assigned_at: at,
          assignment_source: 'MANAGER', assignment_status: 'ACTIVE', notes: sanitizeOrNull(data.note) ?? 'Văn phòng xếp lịch tái khám',
        });
        await repo.insertScheduleChange({
          visit_id: next.visit_id, assignment_id: assignment.assignment_id, changed_by: staffId,
          old_start: null, old_end: null, new_start: start, new_end: end,
          reason: `Xếp lịch tái khám: ${visit.follow_up_reason}`,
        });

        const notify = notifier(client);
        const timeText = formatVnTime(start);
        if (current && String(current.technician_id) !== technicianId) {
          realtime.leaveRequest(current.technician_id, request.request_id, client);
          await notify.users([current.technician_id], {
            type: 'JOB_REASSIGNED', icon: '↩️', title: `Lượt tái khám đơn ${request.request_code} giao cho thợ khác`,
            body: 'Văn phòng đã giao lượt tái khám cho thợ khác. Bạn không cần đến nữa.',
          }, request.request_id);
        }
        await notify.users([technicianId], {
          type: 'FOLLOW_UP_ASSIGNED', icon: '📅', title: `Lịch tái khám · ${request.request_code}`,
          body: `Bạn được giao lượt tái khám lúc ${timeText}.`,
        }, request.request_id);
        await notify.requestCustomer(request.request_id, {
          type: 'FOLLOW_UP_SCHEDULED', icon: '📅', title: `Đã xếp lịch tái khám đơn ${request.request_code}`,
          body: `Kỹ thuật viên sẽ quay lại lúc ${timeText}.`,
        });
        return {
          request_id: toId(request.request_id), request_status: request.request_status,
          previous_visit_id: toId(visit.visit_id), visit: visitView(next),
          assignment_id: toId(assignment.assignment_id), technician_id: toId(technicianId),
        };
      });
      log.operation('CREATE', 'repair_visit', { action: 'follow_up_scheduled', serviceRequestId: result.request_id,
        visitId: result.visit.visit_id, assignmentId: result.assignment_id });
      return result;
    },

    // PATCH /office/requests/:id/follow-up-visit — đổi giờ và / hoặc đổi thợ khi thợ chưa xuất phát.
    // Chỉ áp dụng cho lượt mới nhất (visit_number >= 2) còn SCHEDULED. Đổi giờ thì cập nhật cả giờ hẹn của đơn
    // và ghi lịch sử đổi lịch; khách chỉ được báo khi giờ đổi.
    async rescheduleFollowUp(staffId, rawId, input) {
      const data = parseOrThrow(rescheduleFollowUpSchema, input ?? {}, 'Invalid follow-up schedule.');
      const at = now();
      const result = await base.inTransaction(async (repo, client) => {
        const request = await lockRequest(repo, rawId);
        const visit = await repo.latestVisit(request.request_id);
        if (!visit || Number(visit.visit_number) < 2 || visit.visit_status !== 'SCHEDULED') {
          throw new AppError(409, 'NO_SCHEDULED_FOLLOW_UP', 'The request has no follow-up visit waiting to start.');
        }
        const current = await repo.activeAssignmentOfVisit(visit.visit_id);
        if (current?.travel_started_at) {
          throw new AppError(409, 'CANNOT_RESCHEDULE', 'The technician has already departed; the follow-up visit cannot be changed.');
        }
        const start = data.scheduled_start ? new Date(data.scheduled_start) : new Date(visit.scheduled_start);
        const end = data.scheduled_end ? new Date(data.scheduled_end) : new Date(visit.scheduled_end);
        const timeChanged = !sameTime(start, visit.scheduled_start) || !sameTime(end, visit.scheduled_end);
        const technicianId = data.technician_id ?? (current ? String(current.technician_id) : null);
        const techChanged = !current || String(current.technician_id) !== technicianId;
        if (!technicianId) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid follow-up schedule.', [{ field: 'technician_id', message: 'Select a technician.' }]);
        }
        if (!timeChanged && !techChanged) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid follow-up schedule.', [{ field: 'scheduled_start', message: 'Nothing to change.' }]);
        }
        if (timeChanged) {
          checkWindow(start, end, at);
          await workingDays(client).assertBookable(start, { allowOverride: data.allow_non_working_day === true, field: 'scheduled_start' });
          await workingDays(client).assertBookingWindow(start, { allowOverride: data.allow_outside_booking_window === true, field: 'scheduled_start', now: at });
        }

        const reason = sanitizeOrNull(data.reason);
        const old = { start: visit.scheduled_start, end: visit.scheduled_end };
        if (timeChanged) {
          await repo.updateVisit(visit.visit_id, { scheduled_start: start, scheduled_end: end });
          await repo.updateRequest(request.request_id, { preferred_time: start, preferred_time_end: end });
        }
        if (techChanged && current) {
          await repo.updateAssignment(current.assignment_id, { assignment_status: 'CANCELLED', ended_at: at, end_reason: `Văn phòng đổi thợ lượt tái khám: ${reason}` });
        }
        // Thợ mới: đủ điều kiện như khi văn phòng giao thợ. Giữ thợ cũ: không trùng giờ và có ca chứa giờ bắt đầu khung mới.
        const reasons = await dispatch(client).eligibility(request.request_id, technicianId, { partial: true });
        assertEligible(techChanged || !reasons ? reasons
          : reasons.filter((r) => r === INELIGIBLE.TIME_CONFLICT || r === INELIGIBLE.NO_SHIFT));

        let assignmentId = current?.assignment_id ?? null;
        if (techChanged) {
          const created = await repo.insertAssignment({
            visit_id: visit.visit_id, technician_id: technicianId, assigned_by: staffId, assigned_at: at,
            assignment_source: 'MANAGER', assignment_status: 'ACTIVE', notes: 'Văn phòng đổi thợ lượt tái khám',
          });
          assignmentId = created.assignment_id;
        }
        if (timeChanged) {
          await repo.insertScheduleChange({
            visit_id: visit.visit_id, assignment_id: assignmentId, changed_by: staffId,
            old_start: old.start, old_end: old.end, new_start: start, new_end: end, reason,
          });
        }

        const notify = notifier(client);
        const timeText = formatVnTime(start);
        if (techChanged && current) {
          realtime.leaveRequest(current.technician_id, request.request_id, client);
          await notify.users([current.technician_id], {
            type: 'JOB_REASSIGNED', icon: '↩️', title: `Lượt tái khám đơn ${request.request_code} giao cho thợ khác`,
            body: 'Văn phòng đã đổi thợ cho lượt tái khám. Bạn không cần đến nữa.',
          }, request.request_id);
        }
        await notify.users([technicianId], techChanged
          ? { type: 'FOLLOW_UP_ASSIGNED', icon: '📅', title: `Lịch tái khám · ${request.request_code}`, body: `Bạn được giao lượt tái khám lúc ${timeText}.` }
          : { type: 'JOB_RESCHEDULED', icon: '🕒', title: `Đổi giờ tái khám · ${request.request_code}`, body: `Giờ hẹn mới: ${timeText}.` },
        request.request_id);
        if (timeChanged) {
          await notify.requestCustomer(request.request_id, {
            type: 'FOLLOW_UP_RESCHEDULED', icon: '🕒', title: `Đổi lịch tái khám đơn ${request.request_code}`,
            body: `Giờ hẹn mới: ${timeText}.`,
          });
        }
        return {
          request_id: toId(request.request_id),
          visit: visitView({ ...visit, scheduled_start: start, scheduled_end: end }),
          assignment_id: toId(assignmentId), technician_id: toId(technicianId),
          time_changed: timeChanged, technician_changed: techChanged,
        };
      });
      log.operation('UPDATE', 'repair_visit', { action: 'follow_up_rescheduled', serviceRequestId: result.request_id,
        visitId: result.visit.visit_id, assignmentId: result.assignment_id });
      return result;
    },
  };
}
