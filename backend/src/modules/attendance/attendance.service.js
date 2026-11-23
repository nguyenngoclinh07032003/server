import { withTransaction } from '../../db/transaction.js';
import { env } from '../../config/env.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { toId } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createAccountScope } from '../roles/account-scope.js';
import { createAttendanceRepository } from './attendance.repository.js';
import { toGridRow, toPending } from './attendance.mapper.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { workNotices } from '../notifications/work-notices.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import {
  ATTENDANCE_POLICY, CLOCKING_ROLES, OFFICE_ROLES, crossesMidnight, gridRange, officeGeofence, technicianShiftLabel, vnDate,
} from './attendance.policy.js';
import {
  checkInSchema, dayUpdateSchema, entryParams, gridQuerySchema, idParams, myGridQuerySchema, pendingQuerySchema,
  recordSchema, rejectSchema, shiftOptionsQuerySchema,
} from './attendance.validator.js';

// log: logger con 'Attendance'; clean: lọc XSS ghi chú; isUnique: nhận biết lỗi trùng khóa PostgreSQL 23505.
const log = logger.child('Attendance');
const clean = (value) => (value ? sanitizeRichText(value) : null);
const isUnique = (error) => error?.parent?.code === '23505' || error?.original?.code === '23505';

/** Toạ độ văn phòng từ env; thiếu -> null (không xét vùng). */
export function officeFromEnv(config = env) {
  if (config.OFFICE_LATITUDE === '' || config.OFFICE_LONGITUDE === '') return null;
  return { latitude: Number(config.OFFICE_LATITUDE), longitude: Number(config.OFFICE_LONGITUDE), radiusM: config.OFFICE_RADIUS_M };
}

// Các hàm tạo nhanh AppError nghiệp vụ chấm công: trùng ca, ngày đã khóa lương, ngày nghỉ, ca không khả dụng.
const duplicate = () => new AppError(409, 'ATTENDANCE_SHIFT_DUPLICATE', 'This shift has already been recorded for that day.');
const locked = () => new AppError(422, 'ATTENDANCE_LOCKED', 'This day is locked because payroll has been closed.');
const dayOff = () => new AppError(409, 'ATTENDANCE_DAY_OFF', 'This day is marked as a day off.');
const shiftNotUsable = (message = 'The shift is inactive or does not exist.') => new AppError(422, 'SHIFT_NOT_USABLE', message);
const techShiftNotUsable = (message = 'The technician shift is not yours, not on this day, or cancelled.') =>
  new AppError(422, 'TECHNICIAN_SHIFT_NOT_USABLE', message);

/**
 * Chấm công theo mô hình VietHaShop + GPS khi vào ca (docs/PROMPT_FE_CHAM_CONG_LUONG_V2.md mục 5.2, 5.3).
 *  - Văn phòng chọn ca trong danh mục; thợ chọn ca điều phối xếp trong ngày. Mọi ca vào trạng thái pending.
 *  - Vào ca bắt buộc toạ độ. Văn phòng ngoài bán kính: bắt buộc ghi chú, gắn cờ outside_office_area.
 *  - Quản lý ghi nhận ca hộ (không toạ độ), duyệt / từ chối từng ca; không tự duyệt ca của mình,
 *    chỉ thao tác trên người thuộc role dưới mình (MANAGER không thao tác trên MANAGER khác; ADMIN được hết).
 *  - Ngày đã khóa (is_locked, đặt khi chốt lương) thì mọi thao tác trả 422 ATTENDANCE_LOCKED.
 * actor = { userId, roleCode, permissions: Set } từ phiên đăng nhập.
 */
export function createAttendanceService({
  transaction = withTransaction,
  repository = createAttendanceRepository,
  accountScope = createAccountScope(),
  office = officeFromEnv(),
  policy = ATTENDANCE_POLICY,
  now = () => new Date(),
  notifier = defaultNotifier,
} = {}) {
  const isOffice = (roleCode) => OFFICE_ROLES.includes(roleCode);

  function assertClocking(user, { self = false } = {}) {
    if (!user) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'User not found.');
    if (self && user.account_status !== 'ACTIVE') throw new AppError(401, 'UNAUTHENTICATED', 'Account is not available.');
    if (!CLOCKING_ROLES.includes(user.role_code))
      throw new AppError(403, 'ATTENDANCE_NOT_APPLICABLE', `Role ${user.role_code} does not clock in.`);
  }

  // Thao tác trên công của người khác: chỉ người thuộc role dưới mình.
  const assertScope = (actor, roleCode) =>
    accountScope.assertCanManage(actor, [roleCode], 'You can only manage attendance of staff below your role.');

  // Ca thợ dùng được cho người + ngày: của chính thợ đó, AVAILABLE, bắt đầu trong ngày đó.
  async function usableTechnicianShift(repo, technicianShiftId, userId, day) {
    const ts = await repo.findTechnicianShift(technicianShiftId);
    if (!ts || String(ts.technician_id) !== String(userId) || ts.shift_status !== 'AVAILABLE' || ts.start_day !== day)
      throw techShiftNotUsable();
    return { ...technicianShiftLabel(ts.starts_at, ts.ends_at), technicianShiftId: ts.shift_id };
  }

  async function usableCatalogShift(repo, shiftId) {
    const shift = await repo.findShift(shiftId);
    if (!shift || !shift.is_active) throw shiftNotUsable();
    return { code: shift.shift_code, name: shift.shift_name, startTime: shift.start_hhmm, endTime: shift.end_hhmm, shiftId: shift.shift_id };
  }

  // Dòng ngày dùng được để thêm ca: chưa khóa, chưa nghỉ, chưa đủ số ca.
  async function openDay(repo, userId, day, adding) {
    const row = await repo.ensureDay(userId, day);
    if (row.is_locked) throw locked();
    if (row.is_day_off) throw dayOff();
    if ((await repo.countEntries(row.attendance_id)) + adding > policy.maxShiftsPerDay)
      throw new AppError(409, 'ATTENDANCE_SHIFT_LIMIT', `At most ${policy.maxShiftsPerDay} shifts per day.`);
    return row;
  }

  async function shiftOptions(repo, user, day) {
    const recorded = await repo.recordedOn(user.user_id, day);
    const catalogDone = new Set(recorded.filter((r) => r.shift_id != null).map((r) => String(r.shift_id)));
    const officeKind = isOffice(user.role_code);
    let items;
    if (officeKind) {
      items = (await repo.listShifts()).filter((s) => s.is_active).map((s) => ({
        type: 'CATALOG', shiftId: toId(s.shift_id), technicianShiftId: null, code: s.shift_code, name: s.shift_name,
        startTime: s.start_hhmm, endTime: s.end_hhmm, crossesMidnight: crossesMidnight(s.start_hhmm, s.end_hhmm),
        alreadyRecorded: catalogDone.has(String(s.shift_id)),
      }));
    } else {
      const shifts = await repo.technicianShiftsOn(user.user_id, day);
      items = await Promise.all(shifts.map(async (ts) => {
        const label = technicianShiftLabel(ts.starts_at, ts.ends_at);
        return {
          type: 'TECHNICIAN_SHIFT', shiftId: null, technicianShiftId: toId(ts.shift_id), code: label.code, name: label.name,
          startTime: label.startTime, endTime: label.endTime, crossesMidnight: crossesMidnight(label.startTime, label.endTime),
          alreadyRecorded: await repo.technicianShiftRecorded(ts.shift_id),
        };
      }));
    }
    return {
      userId: toId(user.user_id), workDate: day, kind: officeKind ? 'OFFICE' : 'TECHNICIAN', items,
      requiresOfficeArea: officeKind,
      officeArea: officeKind && office ? { latitude: office.latitude, longitude: office.longitude, radiusM: office.radiusM } : null,
    };
  }

  async function grid(range, userId = null) {
    const repo = repository();
    const staff = await repo.listStaff({ ...range, userId });
    const rows = await repo.gridDays({ ...range, userIds: staff.map((s) => String(s.user_id)) });
    const byUser = new Map(staff.map((s) => [String(s.user_id), []]));
    for (const r of rows) byUser.get(String(r.user_id))?.push(r);
    return staff.map((s) => toGridRow(s, byUser.get(String(s.user_id))));
  }

  async function periodRange(repo, month, year) {
    const period = await repo.findPeriodByMonth(month, year);
    return { range: gridRange(month, year, period), period };
  }

  return {
    // GET /attendance/me/shift-options — ca được chấm hôm nay của chính mình.
    async myShiftOptions(actor) {
      const repo = repository();
      const user = await repo.findStaff(actor.userId);
      assertClocking(user, { self: true });
      return shiftOptions(repo, user, vnDate(now()));
    },

    // GET /attendance/shift-options?userId&workDate — cho quản lý ghi nhận hộ.
    async shiftOptionsFor(actor, query) {
      const q = parseOrThrow(shiftOptionsQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const repo = repository();
      const user = await repo.findStaff(q.userId);
      assertClocking(user);
      await assertScope(actor, user.role_code);
      return shiftOptions(repo, user, q.workDate);
    },

    // POST /attendance/check-in — tự vào ca hôm nay, kèm GPS.
    async checkIn(actor, input) {
      // Kiểm tra tọa độ GPS, shiftId/technicianShiftId và ghi chú theo checkInSchema.
      const data = parseOrThrow(checkInSchema, input ?? {}, 'Invalid check-in data.');
      const at = now();
      // day: ngày làm việc hiện tại theo giờ Việt Nam (YYYY-MM-DD).
      const day = vnDate(at);
      try {
        const result = await transaction(async (client) => {
          const repo = repository(client);
          // Khóa dòng user để tránh nhấn vào ca 2 lần song song gây trùng.
          const user = await repo.lockUser(actor.userId);
          assertClocking(user, { self: true });
          // Phân loại nhân viên văn phòng (chọn ca trong work_shift) vs thợ (chọn ca điều phối technician_shift).
          const officeKind = isOffice(user.role_code);
          let shift;
          if (officeKind) {
            if (!data.shiftId) throw shiftNotUsable('Office staff check in to a shift from the shift catalog (shiftId).');
            shift = await usableCatalogShift(repo, data.shiftId);
          } else {
            if (!data.technicianShiftId) throw techShiftNotUsable('Technicians check in to a shift scheduled by dispatch (technicianShiftId).');
            shift = await usableTechnicianShift(repo, data.technicianShiftId, user.user_id, day);
            if (await repo.technicianShiftRecorded(shift.technicianShiftId)) throw duplicate();
          }
          // Đảm bảo có bản ghi attendance_day của ngày hôm nay, chưa bị khóa lương / đánh dấu nghỉ / vượt số ca tối đa.
          const dayRow = await openDay(repo, user.user_id, day, 1);
          if (shift.shiftId && (await repo.recordedOn(user.user_id, day)).some((r) => String(r.shift_id) === String(shift.shiftId)))
            throw duplicate();

          // Nhân viên văn phòng: kiểm tra khoảng cách GPS tới văn phòng (officeGeofence); ngoài vùng thì bắt buộc gửi note và gắn cờ outside.
          let distanceM = null;
          let outside = false;
          if (officeKind) {
            const geo = officeGeofence(office, data, data.accuracyM, policy.accuracyCapM);
            distanceM = geo.distanceM;
            if (!geo.inside) {
              if (!data.note) throw new AppError(409, 'OUTSIDE_OFFICE_AREA',
                `You are ${geo.distanceM} m from the office (allowed ${office.radiusM} m). Add a note to check in anyway.`,
                [{ field: 'note', message: 'A note is required when checking in outside the office area.' }]);
              outside = true;
            }
          }

          // Ghi bản ghi attendance_entry ở trạng thái pending (chờ quản lý duyệt).
          const entryId = await repo.insertEntry({
            attendance_id: dayRow.attendance_id,
            entry_type: officeKind ? 'CATALOG' : 'TECHNICIAN_SHIFT',
            shift_id: shift.shiftId ?? null,
            technician_shift_id: shift.technicianShiftId ?? null,
            shift_code: shift.code, shift_name: shift.name, start_time: shift.startTime, end_time: shift.endTime,
            source: 'self', status: 'pending', checked_in_at: at,
            check_in_latitude: data.latitude, check_in_longitude: data.longitude, check_in_accuracy_m: data.accuracyM ?? null,
            check_in_distance_m: distanceM, outside_office_area: outside, employee_note: clean(data.note),
          });
          // Chỉ ca ngoài văn phòng mới báo người duyệt (ca bình thường không làm phiền).
          if (outside) await notifier(client).permission(PERMISSIONS.ATTENDANCE_REVIEW,
            workNotices.attendanceOutsideOffice(day, shift.name), { except: user.user_id });
          return { date: day, attendanceId: toId(dayRow.attendance_id), entryId: toId(entryId), outsideOfficeArea: outside, distanceM };
        });
        log.operation('CREATE', 'attendance_entry', { entryId: result.entryId, action: 'check_in', outside: result.outsideOfficeArea });
        return result;
      } catch (error) {
        if (isUnique(error)) throw duplicate();
        throw error;
      }
    },

    // GET /attendance/me?month&year
    async myGrid(actor, query) {
      const q = parseOrThrow(myGridQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const repo = repository();
      const user = await repo.findStaff(actor.userId);
      assertClocking(user, { self: true });
      const { range } = await periodRange(repo, q.month, q.year);
      return (await grid(range, String(actor.userId)))[0] ?? null;
    },

    // GET /attendance?month&year&userId — lưới toàn công ty theo kỳ công (không có kỳ: cả tháng).
    async companyGrid(query) {
      const q = parseOrThrow(gridQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const { range } = await periodRange(repository(), q.month, q.year);
      return { month: q.month, year: q.year, periodStart: range.from, periodEnd: range.to, rows: await grid(range, q.userId ?? null) };
    },

    // POST /attendance — quản lý ghi nhận ca hộ cho một người + một ngày (ca vẫn pending).
    async record(actor, input) {
      const data = parseOrThrow(recordSchema, input ?? {}, 'Invalid attendance record.');
      if (data.workDate > vnDate(now()))
        throw new AppError(422, 'ATTENDANCE_FUTURE_DATE', 'Shifts cannot be recorded for a future date.', [{ field: 'workDate', message: 'Future date.' }]);
      try {
        const result = await transaction(async (client) => {
          const repo = repository(client);
          const user = await repo.lockUser(data.userId);
          assertClocking(user);
          await assertScope(actor, user.role_code);
          const officeKind = isOffice(user.role_code);
          if (officeKind && data.technicianShiftIds?.length)
            throw techShiftNotUsable('Office staff are recorded with catalog shifts (shiftIds).');
          if (!officeKind && data.shiftIds?.length)
            throw shiftNotUsable('Technicians are recorded with dispatch shifts (technicianShiftIds).');

          const shifts = officeKind
            ? await Promise.all((data.shiftIds ?? []).map((sid) => usableCatalogShift(repo, sid)))
            : await Promise.all((data.technicianShiftIds ?? []).map((tid) => usableTechnicianShift(repo, tid, user.user_id, data.workDate)));
          const dayRow = await openDay(repo, user.user_id, data.workDate, shifts.length);
          const recorded = await repo.recordedOn(user.user_id, data.workDate);
          for (const s of shifts) {
            const taken = s.shiftId
              ? recorded.some((r) => String(r.shift_id) === String(s.shiftId))
              : await repo.technicianShiftRecorded(s.technicianShiftId);
            if (taken) throw duplicate();
          }
          for (const s of shifts) {
            await repo.insertEntry({
              attendance_id: dayRow.attendance_id,
              entry_type: s.shiftId ? 'CATALOG' : 'TECHNICIAN_SHIFT',
              shift_id: s.shiftId ?? null, technician_shift_id: s.technicianShiftId ?? null,
              shift_code: s.code, shift_name: s.name, start_time: s.startTime, end_time: s.endTime,
              source: 'manager', status: 'pending', recorded_by: actor.userId,
            });
          }
          if (data.note) await repo.updateDay(dayRow.attendance_id, { note: clean(data.note) });
          return { attendanceId: toId(dayRow.attendance_id), count: shifts.length };
        });
        log.operation('CREATE', 'attendance_entry', { attendanceId: result.attendanceId, action: 'record', count: result.count });
        return { attendanceId: result.attendanceId };
      } catch (error) {
        if (isUnique(error)) throw duplicate();
        throw error;
      }
    },

    // PATCH /attendance/:id — đánh dấu nghỉ / ghi chú.
    async updateDay(actor, rawId, input) {
      const { id } = parseOrThrow(idParams, { id: String(rawId ?? '') }, 'Invalid attendance ID.', 'id');
      const data = parseOrThrow(dayUpdateSchema, input ?? {}, 'Invalid attendance day.');
      await transaction(async (client) => {
        const repo = repository(client);
        const dayRow = await repo.findDay(id);
        if (!dayRow) throw new AppError(404, 'ATTENDANCE_NOT_FOUND', 'Attendance day not found.');
        await assertScope(actor, dayRow.role_code);
        if (dayRow.is_locked) throw locked();
        // Không cho đánh dấu nghỉ khi ngày còn ca chưa bị từ chối (VietHaShop cho phép -> ngày nghỉ vẫn được trả lương).
        if (data.isDayOff === true && (await repo.countEntries(id, { excludeRejected: true })) > 0)
          throw new AppError(409, 'ATTENDANCE_DAY_HAS_SHIFTS', 'Remove or reject the shifts of this day before marking it as a day off.');
        await repo.updateDay(id, { is_day_off: data.isDayOff, note: data.note === undefined ? undefined : clean(data.note) });
      });
      log.operation('UPDATE', 'attendance_day', { attendanceId: Number(id) });
      return null;
    },

    // DELETE /attendance/:id/shifts/:entryId — xóa ca; ngày không còn ca (và không phải ngày nghỉ, không ghi chú) thì xóa ngày.
    async deleteEntry(actor, rawId, rawEntryId) {
      const { id, entryId } = parseOrThrow(entryParams, { id: String(rawId ?? ''), entryId: String(rawEntryId ?? '') }, 'Invalid ID.', 'id');
      await transaction(async (client) => {
        const repo = repository(client);
        const dayRow = await repo.findDay(id);
        if (!dayRow) throw new AppError(404, 'ATTENDANCE_NOT_FOUND', 'Attendance day not found.');
        await assertScope(actor, dayRow.role_code);
        if (dayRow.is_locked) throw locked();
        const entry = await repo.findEntry(id, entryId);
        if (!entry) throw new AppError(404, 'ATTENDANCE_ENTRY_NOT_FOUND', 'Shift record not found.');
        await repo.deleteEntry(entryId);
        if (!dayRow.is_day_off && !dayRow.note && (await repo.countEntries(id)) === 0) await repo.deleteDay(id);
      });
      log.operation('DELETE', 'attendance_entry', { entryId: Number(entryId) });
      return null;
    },

    // GET /attendance/pending?outsideOnly
    async pending(query) {
      const q = parseOrThrow(pendingQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const rows = await repository().pendingEntries({ outsideOnly: q.outsideOnly === 'true', limit: policy.pendingLimit });
      return rows.map(toPending);
    },

    // POST /attendance/:id/shifts/:entryId/approve | reject
    async review(actor, rawId, rawEntryId, decision, input = {}) {
      const { id, entryId } = parseOrThrow(entryParams, { id: String(rawId ?? ''), entryId: String(rawEntryId ?? '') }, 'Invalid ID.', 'id');
      const reason = decision === 'rejected' ? parseOrThrow(rejectSchema, input ?? {}, 'Invalid rejection.').reason : null;
      await transaction(async (client) => {
        const repo = repository(client);
        const dayRow = await repo.findDay(id);
        if (!dayRow) throw new AppError(404, 'ATTENDANCE_NOT_FOUND', 'Attendance day not found.');
        if (String(dayRow.user_id) === String(actor.userId))
          throw new AppError(403, 'CANNOT_REVIEW_OWN', 'You cannot review your own shifts.');
        await assertScope(actor, dayRow.role_code);
        if (dayRow.is_locked) throw locked();
        const entry = await repo.findEntry(id, entryId);
        if (!entry) throw new AppError(404, 'ATTENDANCE_ENTRY_NOT_FOUND', 'Shift record not found.');
        await repo.updateEntry(entryId, { status: decision, approved_by: actor.userId, approved_at: now(), reject_reason: clean(reason) });
        await notifier(client).users([dayRow.user_id], decision === 'rejected'
          ? workNotices.attendanceRejected(dayRow.work_date, entry.shift_name, clean(reason))
          : workNotices.attendanceApproved(dayRow.work_date, entry.shift_name));
      });
      log.operation('UPDATE', 'attendance_entry', { entryId: Number(entryId), action: decision });
      return null;
    },
  };
}
