import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { toId } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createAccountScope } from '../roles/account-scope.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { workNotices } from '../notifications/work-notices.js';
import { createHolidaysRepository } from '../holidays/holidays.repository.js';
import { createWorkingDays } from '../holidays/holidays.service.js';
import { createAttendanceRepository } from './attendance.repository.js';
import { toLeave } from './attendance.mapper.js';
import { OFFICE_ROLES, OFFICE_SCHEDULE, buildOfficeSchedule, gridRange, isPaidLeave, monthOf } from './attendance.policy.js';
import {
  leaveCancelSchema, leaveCreateSchema, leaveListQuerySchema, myLeaveQuerySchema, myScheduleQuerySchema, scheduleQuerySchema,
} from './attendance.validator.js';

const log = logger.child('Leaves');
const clean = (value) => (value ? sanitizeRichText(value) : null);
// Repository ngày lễ rỗng: dùng khi chạy với repository chấm công giả (test) — không có ngày lễ nào.
const noHolidays = () => ({ async list() { return []; }, async find() { return null; } });

/**
 * Lịch ca NVVP + nghỉ theo ca (nhóm chốt 23/11). Áp cho OFFICE_ROLES (OFFICE_STAFF, MANAGER); thợ dùng ca thợ.
 *  - Lịch tính theo luật (buildOfficeSchedule): ca S / C, Thứ 2 – Thứ 7, Chủ nhật + ngày lễ nghỉ.
 *  - Không có đơn xin nghỉ: nhân viên báo ngoài hệ thống, quản lý (attendance.manage, chỉ người role dưới mình)
 *    ghi nghỉ vào lịch kèm lý do -> có hiệu lực ngay; hủy (đi làm lại) cũng kèm lý do.
 *  - Lúc ghi: 3 ca có lương / tháng dương lịch, quá thì không lương (chỉ đánh dấu; tiền lương do nhóm tự viết).
 * actor = { userId, roleCode, permissions: Set } từ phiên đăng nhập.
 */
export function createLeavesService({
  transaction = withTransaction,
  repository = createAttendanceRepository,
  holidays = repository === createAttendanceRepository ? createHolidaysRepository : noHolidays,
  accountScope = createAccountScope(),
  notifier = defaultNotifier,
  policy = OFFICE_SCHEDULE,
  now = () => new Date(),
} = {}) {
  const workingDays = createWorkingDays(holidays);
  const base = createBaseService({ transaction, repository });
  // Ghi / hủy nghỉ cho người khác: chỉ người role dưới mình, không tự sửa lịch của chính mình.
  async function assertCanEdit(actor, user) {
    if (String(user.user_id) === String(actor.userId))
      throw new AppError(403, 'CANNOT_EDIT_OWN_SCHEDULE', 'You cannot change your own shift schedule; ask your manager.');
    await accountScope.assertCanManage(actor, [user.role_code], 'You can only manage the schedule of staff below your role.');
  }

  // Người phải tồn tại và thuộc nhóm có lịch ca văn phòng.
  function assertOfficeUser(user) {
    if (!user) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'User not found.');
    if (!OFFICE_ROLES.includes(user.role_code))
      throw new AppError(422, 'SCHEDULE_NOT_APPLICABLE', 'Only office staff have a fixed shift schedule; technicians use technician shifts.');
  }

  // Lịch tháng của một người: ca từng ngày, số ca phép có lương đã dùng / hạn mức.
  async function schedule(userId, month, year) {
    const repo = repository();
    const user = await repo.findStaff(userId);
    assertOfficeUser(user);
    const range = gridRange(month, year, null);
    const [shifts, holidayRows, leaves, paidUsed] = await Promise.all([
      repo.officeScheduleShifts(policy.shiftCodes), holidays().list(range),
      repo.activeLeaves(userId, range.from, range.to), repo.countPaidLeaves(userId, range.from, range.to),
    ]);
    const days = buildOfficeSchedule({ ...range, shifts, leaves, holidays: new Map(holidayRows.map((h) => [h.holiday_date, h.holiday_name])) });
    return {
      userId: toId(userId), month, year, from: range.from, to: range.to,
      paidLeaveLimit: policy.paidLeavePerMonth, paidLeaveUsed: paidUsed,
      days: days.map((d) => ({ ...d, shifts: d.shifts.map((s) => ({ ...s, shiftId: toId(s.shiftId), leaveId: s.leaveId == null ? null : toId(s.leaveId) })) })),
    };
  }

  return {
    // GET /attendance/me/schedule?month&year — lịch ca tháng của chính mình.
    mySchedule(actor, query) {
      const q = parseOrThrow(myScheduleQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      return schedule(String(actor.userId), q.month, q.year);
    },

    // GET /attendance/schedule?userId&month&year — lịch ca của một nhân viên (bỏ userId = của mình).
    scheduleFor(actor, query) {
      const q = parseOrThrow(scheduleQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      return schedule(q.userId ?? String(actor.userId), q.month, q.year);
    },

    // POST /attendance/leaves — quản lý ghi nghỉ cho nhân viên (một ngày, ca S / C, bỏ trống = cả ngày), kèm lý do.
    // Có hiệu lực ngay; được ghi cả ngày đã qua (sửa lịch). Ca đã chấm công / đã ghi nghỉ thì 409.
    async create(actor, input) {
      const data = parseOrThrow(leaveCreateSchema, input ?? {}, 'Invalid leave data.');
      const result = await base.inTransaction(async (repo, client) => {
        // Khóa người: 2 lần ghi nghỉ cùng lúc đếm suất phép đúng (lần sau thấy lần trước).
        const user = await repo.lockUser(data.userId);
        assertOfficeUser(user);
        await assertCanEdit(actor, user);
        const blocked = await workingDays(client).nonWorking(data.leaveDate);
        if (blocked) throw new AppError(409, 'NOT_A_WORKING_DAY', 'This day is a Sunday or public holiday; there is no shift to take off.',
          [{ field: 'leaveDate', message: blocked.reason === 'SUNDAY' ? 'SUNDAY' : `HOLIDAY:${blocked.holidayName}` }]);

        const shifts = (await repo.officeScheduleShifts(policy.shiftCodes))
          .filter((s) => !data.shiftCodes || data.shiftCodes.includes(s.shift_code));
        if (!shifts.length) throw new AppError(422, 'SHIFT_NOT_USABLE', 'The office shifts (S / C) are not configured or inactive.');
        const recorded = await repo.recordedOn(data.userId, data.leaveDate);
        const active = await repo.activeLeaves(data.userId, data.leaveDate, data.leaveDate);
        for (const s of shifts) {
          if (recorded.some((r) => String(r.shift_id) === String(s.shift_id)))
            throw new AppError(409, 'SHIFT_ALREADY_RECORDED', `${s.shift_name} of this day has already been checked in; remove that record first.`);
          if (active.some((l) => String(l.shift_id) === String(s.shift_id)))
            throw new AppError(409, 'LEAVE_DUPLICATE', `${s.shift_name} of this day is already marked as leave.`);
        }

        const { from, to } = monthOf(data.leaveDate);
        const reason = clean(data.reason);
        const items = [];
        for (const s of shifts) {
          // Đếm lại sau mỗi ca vừa ghi (cùng transaction) để ca thứ 4 trong tháng thành không lương.
          const isPaid = isPaidLeave(await repo.countPaidLeaves(data.userId, from, to), policy);
          const leaveId = await repo.insertLeave({
            user_id: data.userId, leave_date: data.leaveDate, shift_id: s.shift_id, reason, status: 'ACTIVE', is_paid: isPaid, recorded_by: actor.userId,
          });
          items.push({ leaveId: toId(leaveId), shiftId: toId(s.shift_id), shiftCode: s.shift_code, shiftName: s.shift_name, isPaid });
        }
        const notify = notifier(client);
        for (const it of items) await notify.users([data.userId], workNotices.leaveRecorded(data.leaveDate, it.shiftName, it.isPaid, reason));
        return { userId: toId(data.userId), leaveDate: data.leaveDate, reason, items };
      });
      log.operation('CREATE', 'leave_request', { userId: result.userId, leaveIds: result.items.map((i) => i.leaveId) });
      return result;
    },

    // DELETE /attendance/leaves/:id — quản lý hủy một lần nghỉ (nhân viên đi làm lại như lịch), kèm lý do; trả lại suất phép.
    async cancel(actor, rawId, input) {
      const { id } = base.parseIds({ id: rawId }, 'Invalid leave ID.');
      const { reason } = parseOrThrow(leaveCancelSchema, input ?? {}, 'Invalid cancellation.');
      await base.inTransaction(async (repo, client) => {
        const leave = base.orNotFound(await repo.findLeave(id), 'LEAVE_NOT_FOUND', 'Leave record not found.');
        await assertCanEdit(actor, leave);
        if (leave.status !== 'ACTIVE') throw new AppError(409, 'LEAVE_NOT_ACTIVE', 'This leave has already been cancelled.');
        await repo.updateLeave(id, { status: 'CANCELLED', cancelled_by: actor.userId, cancelled_at: now(), cancel_reason: clean(reason) });
        await notifier(client).users([leave.user_id], workNotices.leaveCancelled(leave.leave_date, leave.shift_name, clean(reason)));
      });
      log.operation('UPDATE', 'leave_request', { leaveId: Number(id), action: 'cancel' });
      return { leaveId: toId(id), status: 'CANCELLED' };
    },

    // GET /attendance/leaves/me?month&year — các lần nghỉ của chính mình.
    async listMine(actor, query) {
      const q = parseOrThrow(myLeaveQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const range = q.month ? gridRange(q.month, q.year, null) : {};
      return (await repository().listLeaves({ ...range, userId: String(actor.userId) })).map(toLeave);
    },

    // GET /attendance/leaves?status&month&year&userId — danh sách cho văn phòng (tối đa 500 dòng).
    async list(query) {
      const q = parseOrThrow(leaveListQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const range = q.month ? gridRange(q.month, q.year, null) : {};
      return (await repository().listLeaves({ ...range, status: q.status ?? null, userId: q.userId ?? null })).map(toLeave);
    },
  };
}
