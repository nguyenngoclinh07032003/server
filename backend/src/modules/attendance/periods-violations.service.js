import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createAccountScope } from '../roles/account-scope.js';
import { createAttendanceRepository } from './attendance.repository.js';
import { toPeriod, toViolation } from './attendance.mapper.js';
import { CLOCKING_ROLES } from './attendance.policy.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { workNotices } from '../notifications/work-notices.js';
import {
  idParams, myViolationsQuerySchema, periodCreateSchema, periodListQuerySchema, periodUpdateSchema,
  violationCreateSchema, violationsQuerySchema, violationUpdateSchema,
} from './attendance.validator.js';

// log: logger con 'AttendanceConfig'; clean: lọc XSS; isUnique: bắt mã lỗi PostgreSQL 23505; parseId: kiểm tra ID dương.
const log = logger.child('AttendanceConfig');
// Làm sạch văn bản người dùng nhập; rỗng / null -> null.
const clean = (value) => (value ? sanitizeRichText(value) : null);
// Lỗi UNIQUE của PostgreSQL (23505), ở đây là trùng tháng / năm của kỳ công.
const isUnique = (error) => error?.parent?.code === '23505' || error?.original?.code === '23505';
// Kiểm tra ID trên URL, sai -> 400.
const parseId = (raw, what) => parseOrThrow(idParams, { id: String(raw ?? '') }, `Invalid ${what} ID.`, 'id').id;

/**
 * Kỳ công (/attendance/periods) và vi phạm (/violations), như VietHaShop. Khác VietHaShop:
 *  - Kỳ công không được chồng ngày (409 PERIOD_OVERLAP).
 *  - Vi phạm chỉ ghi cho nhân sự chấm công, và chỉ người thuộc role dưới mình.
 * Khóa theo kỳ đã chốt lương (PERIOD_ / VIOLATION_LOCKED_BY_PAYROLL) làm cùng phần lương.
 */
export function createPeriodsViolationsService({
  transaction = withTransaction,
  repository = createAttendanceRepository,
  accountScope = createAccountScope(),
  notifier = defaultNotifier,
} = {}) {
  // Chỉ được quản lý vi phạm của người thuộc role dưới mình (theo account-scope).
  const assertScope = (actor, roleCode) =>
    accountScope.assertCanManage(actor, [roleCode], 'You can only manage violations of staff below your role.');

  // Kỳ công không được chồng ngày với kỳ khác (trừ kỳ đang sửa) -> 409 PERIOD_OVERLAP.
  async function assertNoOverlap(repo, start, end, exceptId = null) {
    const clash = await repo.overlappingPeriod(start, end, exceptId);
    if (clash) throw new AppError(409, 'PERIOD_OVERLAP', `The dates overlap period ${clash.pay_month}/${clash.pay_year}.`,
      [{ field: 'periodStart', message: `Overlaps period ${clash.pay_month}/${clash.pay_year}.` }]);
  }

  return {
    // ------------------------------------------------------------- kỳ công
    // Danh sách kỳ công, lọc theo năm nếu có.
    async listPeriods(query) {
      const q = parseOrThrow(periodListQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      return (await repository().listPeriods(q.year ?? null)).map(toPeriod);
    },

    // Một kỳ công; không có -> 404.
    async getPeriod(rawId) {
      const period = await repository().findPeriod(parseId(rawId, 'period'));
      if (!period) throw new AppError(404, 'PERIOD_NOT_FOUND', 'Attendance period not found.');
      return toPeriod(period);
    },

    // Tạo kỳ công; khóa bảng kỳ công để kiểm tra chồng ngày tuần tự. Trùng tháng / năm -> 409 PERIOD_EXISTS.
    async createPeriod(actorId, input) {
      const d = parseOrThrow(periodCreateSchema, input ?? {}, 'Invalid attendance period.');
      try {
        const period = await transaction(async (client) => {
          const repo = repository(client);
          await repo.lockPeriods();
          await assertNoOverlap(repo, d.periodStart, d.periodEnd);
          const id = await repo.insertPeriod({
            pay_month: d.payMonth, pay_year: d.payYear, period_start: d.periodStart, period_end: d.periodEnd,
            min_shifts_for_bonus: d.minShiftsForBonus, bonus_amount: d.bonusAmount, max_errors_for_allowance: d.maxErrorsForAllowance,
            count_sunday_in_bonus: d.countSundayInBonus, note: clean(d.note), created_by: actorId, updated_by: actorId,
          });
          return repo.findPeriod(id);
        });
        log.operation('CREATE', 'attendance_period', { periodId: Number(period.period_id), month: d.payMonth, year: d.payYear });
        return toPeriod(period);
      } catch (error) {
        if (isUnique(error)) throw new AppError(409, 'PERIOD_EXISTS', `A period for ${d.payMonth}/${d.payYear} already exists.`);
        throw error;
      }
    },

    // Sửa kỳ công (không đổi tháng / năm); ghép ngày mới với ngày cũ rồi kiểm tra 0–62 ngày và chồng kỳ.
    async updatePeriod(actorId, rawId, input) {
      const periodId = parseId(rawId, 'period');
      const d = parseOrThrow(periodUpdateSchema, input ?? {}, 'Invalid attendance period.');
      const period = await transaction(async (client) => {
        const repo = repository(client);
        await repo.lockPeriods();
        const current = await repo.findPeriod(periodId);
        if (!current) throw new AppError(404, 'PERIOD_NOT_FOUND', 'Attendance period not found.');
        const start = d.periodStart ?? current.period_start;
        const end = d.periodEnd ?? current.period_end;
        const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
        if (days < 0 || days > 62) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid attendance period.',
          [{ field: 'periodEnd', message: 'periodEnd must be 0-62 days after periodStart.' }]);
        await assertNoOverlap(repo, start, end, periodId);
        await repo.updatePeriod(periodId, {
          period_start: d.periodStart, period_end: d.periodEnd, min_shifts_for_bonus: d.minShiftsForBonus,
          bonus_amount: d.bonusAmount, max_errors_for_allowance: d.maxErrorsForAllowance,
          count_sunday_in_bonus: d.countSundayInBonus, note: d.note === undefined ? undefined : clean(d.note), updated_by: actorId,
        });
        return repo.findPeriod(periodId);
      });
      log.operation('UPDATE', 'attendance_period', { periodId: Number(periodId) });
      return toPeriod(period);
    },

    // Xóa cứng một kỳ công.
    async deletePeriod(rawId) {
      const periodId = parseId(rawId, 'period');
      await transaction(async (client) => {
        const repo = repository(client);
        if (!(await repo.findPeriod(periodId))) throw new AppError(404, 'PERIOD_NOT_FOUND', 'Attendance period not found.');
        await repo.deletePeriod(periodId);
      });
      log.operation('DELETE', 'attendance_period', { periodId: Number(periodId) });
      return null;
    },

    // ------------------------------------------------------------- vi phạm
    // Vi phạm của chính người đang đăng nhập, kèm tổng số và tổng tiền phạt.
    async myViolations(actor, query) {
      const q = parseOrThrow(myViolationsQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      return summarize(await repository().listViolations({ from: q.from ?? null, to: q.to ?? null, userId: String(actor.userId) }));
    },

    // Vi phạm của mọi người (lọc theo khoảng ngày / người).
    async listViolations(query) {
      const q = parseOrThrow(violationsQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      return summarize(await repository().listViolations({ from: q.from ?? null, to: q.to ?? null, userId: q.userId ?? null }));
    },

    // Ghi vi phạm cho nhân sự chấm công thuộc role dưới mình, rồi báo cho người đó.
    async createViolation(actor, input) {
      const d = parseOrThrow(violationCreateSchema, input ?? {}, 'Invalid violation.');
      const id = await transaction(async (client) => {
        const repo = repository(client);
        const user = await repo.findStaff(d.userId);
        if (!user) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'User not found.');
        if (!CLOCKING_ROLES.includes(user.role_code))
          throw new AppError(422, 'VIOLATION_NOT_APPLICABLE', `Violations apply to staff who clock in, not ${user.role_code}.`);
        await assertScope(actor, user.role_code);
        const violationId = await repo.insertViolation({
          user_id: d.userId, violation_date: d.violationDate, fine_amount: d.fineAmount,
          description: clean(d.description), recorded_by: actor.userId,
        });
        await notifier(client).users([d.userId], workNotices.violationRecorded(d.violationDate, d.fineAmount));
        return violationId;
      });
      log.operation('CREATE', 'employee_violation', { violationId: Number(id), userId: Number(d.userId) });
      return findOne(id);
    },

    // Sửa vi phạm (ngày / tiền phạt / mô tả) trong phạm vi role được quản lý.
    async updateViolation(actor, rawId, input) {
      const violationId = parseId(rawId, 'violation');
      const d = parseOrThrow(violationUpdateSchema, input ?? {}, 'Invalid violation.');
      await transaction(async (client) => {
        const repo = repository(client);
        const current = await repo.findViolation(violationId);
        if (!current) throw new AppError(404, 'VIOLATION_NOT_FOUND', 'Violation not found.');
        await assertScope(actor, current.role_code);
        await repo.updateViolation(violationId, {
          violation_date: d.violationDate, fine_amount: d.fineAmount,
          description: d.description === undefined ? undefined : clean(d.description),
        });
      });
      log.operation('UPDATE', 'employee_violation', { violationId: Number(violationId) });
      return findOne(violationId);
    },

    // Xóa cứng vi phạm trong phạm vi role được quản lý.
    async deleteViolation(actor, rawId) {
      const violationId = parseId(rawId, 'violation');
      await transaction(async (client) => {
        const repo = repository(client);
        const current = await repo.findViolation(violationId);
        if (!current) throw new AppError(404, 'VIOLATION_NOT_FOUND', 'Violation not found.');
        await assertScope(actor, current.role_code);
        await repo.deleteViolation(violationId);
      });
      log.operation('DELETE', 'employee_violation', { violationId: Number(violationId) });
      return null;
    },
  };

  // Đọc lại một vi phạm (đọc ngoài transaction, sau khi đã commit); không có -> null.
  async function findOne(violationId) {
    const [row] = await repository().listViolations({ violationId: String(violationId) });
    return row ? toViolation(row) : null;
  }
}

// Danh sách vi phạm kèm tổng: số dòng và tổng tiền phạt (làm tròn 2 số lẻ, chỉ để hiển thị).
function summarize(rows) {
  const items = rows.map(toViolation);
  const totalFine = Math.round(items.reduce((sum, v) => sum + v.fineAmount, 0) * 100) / 100;
  return { items, summary: { count: items.length, totalFine } };
}
