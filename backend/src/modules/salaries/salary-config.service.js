import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { vnDate } from '../attendance/attendance.policy.js';
import { createSalaryConfigRepository, USER_TABLES } from './salary-config.repository.js';
import {
  toAllowance, toAttendanceBonus, toPosition, toPositionPolicy, toSalaryUser, toShiftRate,
} from './salary-config.mapper.js';
import {
  allowanceCreateSchema, allowanceUpdateSchema, asOfQuerySchema, attendanceBonusCreateSchema,
  attendanceBonusUpdateSchema, currentQuerySchema, idParams, positionFilterSchema, positionPolicyCreateSchema,
  positionPolicyUpdateSchema, shiftRateCreateSchema, shiftRateUpdateSchema, userFilterSchema,
} from './salary-config.validator.js';

const log = logger.child('SalaryConfig');
// Lỗi vi phạm UNIQUE của PostgreSQL (23505), ở đây là trùng ngày hiệu lực.
const isUnique = (error) => error?.parent?.code === '23505' || error?.original?.code === '23505';
// Chuyển NUMERIC sang số; null giữ null.
const num = (value) => (value == null ? null : Number(value));

// Ba loại ghi đè riêng theo nhân viên: cùng luồng thêm / sửa / xóa, khác cột tiền và mã lỗi.
const RESOURCES = {
  shiftRates: {
    code: 'SHIFT_RATE', label: 'Shift rate', table: USER_TABLES.shiftRates.table, map: toShiftRate,
    create: shiftRateCreateSchema, update: shiftRateUpdateSchema,
    fields: (d) => ({ rate_per_shift: d.ratePerCa, day_type: d.dayType }),
  },
  allowances: {
    code: 'ALLOWANCE', label: 'Allowance', table: USER_TABLES.allowances.table, map: toAllowance,
    create: allowanceCreateSchema, update: allowanceUpdateSchema,
    fields: (d) => ({ amount: d.amount }),
  },
  attendanceBonuses: {
    code: 'ATTENDANCE_BONUS', label: 'Attendance bonus', table: USER_TABLES.attendanceBonuses.table, map: toAttendanceBonus,
    create: attendanceBonusCreateSchema, update: attendanceBonusUpdateSchema,
    fields: (d) => ({ bonus_amount: d.bonusAmount }),
  },
};

// Dòng có hiệu lực tại ngày asOf: danh sách đã sắp ngày hiệu lực giảm dần -> dòng đầu tiên <= asOf.
const latestAsOf = (rows, asOf) => rows.find((r) => r.effective_ymd <= asOf) ?? null;
// Gom các dòng thành Map theo giá trị cột key (giữ nguyên thứ tự trong từng nhóm).
const byKey = (rows, key) => rows.reduce((map, r) => map.set(String(r[key]), [...(map.get(String(r[key])) ?? []), r]), new Map());

/**
 * Cấu hình lương (/salaries/config). Chỉ lưu và đọc cấu hình; KHÔNG tính lương.
 * Giá trị đang áp dụng cho một nhân viên (trường `effective`) lấy theo thứ tự:
 * ghi đè riêng (USER) -> chính sách chức vụ (POSITION) -> kỳ công (PERIOD, chỉ thưởng chuyên cần) -> không có (NONE).
 */
export function createSalaryConfigService({
  transaction = withTransaction,
  repository = createSalaryConfigRepository,
  now = () => new Date(),
} = {}) {
  // Kiểm tra ID trên URL, sai -> 400.
  const parseId = (raw, label) => parseOrThrow(idParams, { id: String(raw ?? '') }, `Invalid ${label} ID.`, 'id').id;
  // Hôm nay theo giờ VN (YYYY-MM-DD), mặc định cho asOf.
  const today = () => vnDate(now());

  // Chính sách đang áp dụng của từng chức vụ tại ngày asOf.
  // Trả về một hàm tra cứu theo position_id (không có chức vụ / chính sách -> null).
  async function policiesAsOf(repo, asOf) {
    const byPosition = byKey(await repo.listPolicies(), 'position_id');
    return (positionId) => (positionId == null ? null : latestAsOf(byPosition.get(String(positionId)) ?? [], asOf));
  }

  // Dữ liệu chung cho các API /current: ngày asOf, danh sách nhân viên, ghi đè theo người, chính sách theo chức vụ.
  async function currentContext(resource, query) {
    const { asOf = today(), includeInactive } = parseOrThrow(currentQuerySchema, query ?? {}, 'Invalid query.');
    const repo = repository();
    const [employees, items] = await Promise.all([repo.listEmployees({ includeInactive }), repo.listUserItems(resource)]);
    const itemsByUser = byKey(items, 'user_id');
    return {
      asOf, repo, employees,
      itemsOf: (userId) => itemsByUser.get(String(userId)) ?? [],
      policyOf: await policiesAsOf(repo, asOf),
    };
  }

  // Tạo bộ list / create / update / remove cho một loại ghi đè riêng (theo RESOURCES).
  function userOps(resource) {
    const r = RESOURCES[resource];
    const notFound = () => new AppError(404, `${r.code}_NOT_FOUND`, `${r.label} not found.`);
    const exists = () => new AppError(409, `${r.code}_EXISTS`, `${r.label} already exists for this effective date.`,
      [{ field: 'effectiveDate', message: 'Another record already uses this effective date.' }]);

    return {
      // Lịch sử ghi đè, lọc theo userId nếu có.
      async list(query) {
        const { userId } = parseOrThrow(userFilterSchema, query ?? {}, 'Invalid query.');
        return (await repository().listUserItems(resource, { userId })).map(r.map);
      },

      // Thêm ghi đè cho nhân viên có cấu hình lương.
      // Lưu ý: trùng ngày hiệu lực bị DB chặn (UNIQUE) và đổi thành 409 *_EXISTS.
      async create(actorId, input) {
        const data = parseOrThrow(r.create, input ?? {}, `Invalid ${r.label.toLowerCase()}.`);
        try {
          const row = await transaction(async (client) => {
            const repo = repository(client);
            if (!(await repo.findEmployee(data.userId)))
              throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'Employee not found.', [{ field: 'userId', message: 'Employee not found.' }]);
            const rowId = await repo.insertUserItem(resource, {
              user_id: data.userId, ...r.fields(data), effective_date: data.effectiveDate, note: data.note ?? null,
              created_by: actorId, updated_by: actorId,
            });
            return repo.findUserItem(resource, rowId);
          });
          log.operation('CREATE', r.table, { id: Number(row[USER_TABLES[resource].id]), userId: Number(data.userId) });
          return r.map(row);
        } catch (error) {
          if (isUnique(error)) throw exists();
          throw error;
        }
      },

      // Sửa ghi đè (tiền / ngày hiệu lực / ghi chú); không đổi được nhân viên hay loại ngày.
      async update(actorId, rawId, input) {
        const rowId = parseId(rawId, r.label.toLowerCase());
        const data = parseOrThrow(r.update, input ?? {}, `Invalid ${r.label.toLowerCase()}.`);
        try {
          const row = await transaction(async (client) => {
            const repo = repository(client);
            if (!(await repo.findUserItem(resource, rowId))) throw notFound();
            await repo.updateUserItem(resource, rowId, {
              ...r.fields(data), effective_date: data.effectiveDate, note: data.note, updated_by: actorId,
            });
            return repo.findUserItem(resource, rowId);
          });
          log.operation('UPDATE', r.table, { id: Number(rowId) });
          return r.map(row);
        } catch (error) {
          if (isUnique(error)) throw exists();
          throw error;
        }
      },

      // Xóa cứng một dòng ghi đè.
      async remove(rawId) {
        const rowId = parseId(rawId, r.label.toLowerCase());
        await transaction(async (client) => {
          const repo = repository(client);
          if (!(await repo.findUserItem(resource, rowId))) throw notFound();
          await repo.deleteUserItem(resource, rowId);
        });
        log.operation('DELETE', r.table, { id: Number(rowId) });
      },
    };
  }

  const shiftRates = userOps('shiftRates');
  const allowances = userOps('allowances');
  const attendanceBonuses = userOps('attendanceBonuses');

  const policyNotFound = () => new AppError(404, 'POSITION_POLICY_NOT_FOUND', 'Position policy not found.');
  const policyExists = () => new AppError(409, 'POSITION_POLICY_EXISTS', 'Position policy already exists for this effective date.',
    [{ field: 'effectiveDate', message: 'Another policy already uses this effective date.' }]);

  return {
    // ------------------------------------------------------------ đơn giá ca
    // Đơn giá ca ngày thường / Chủ nhật đang áp dụng của từng nhân viên.
    // Lưu ý: source = 'USER' khi có ít nhất một loại ngày ghi đè riêng; loại còn lại vẫn có thể lấy từ chức vụ.
    async shiftRatesCurrent(query) {
      const { asOf, employees, itemsOf, policyOf } = await currentContext('shiftRates', query);
      return employees.map((emp) => {
        const own = itemsOf(emp.user_id);
        const weekday = latestAsOf(own.filter((x) => x.day_type === 'weekday'), asOf);
        const sunday = latestAsOf(own.filter((x) => x.day_type === 'sunday'), asOf);
        const policy = policyOf(emp.position_id);
        return {
          user: toSalaryUser(emp),
          weekday: weekday && toShiftRate(weekday),
          sunday: sunday && toShiftRate(sunday),
          effective: {
            weekday: num(weekday?.rate_per_shift ?? policy?.weekday_rate),
            sunday: num(sunday?.rate_per_shift ?? policy?.sunday_rate),
            source: weekday || sunday ? 'USER' : policy ? 'POSITION' : 'NONE',
          },
        };
      });
    },
    listShiftRates: shiftRates.list,
    createShiftRate: shiftRates.create,
    updateShiftRate: shiftRates.update,
    deleteShiftRate: shiftRates.remove,

    // ------------------------------------------------------------ phụ cấp
    // Phụ cấp đang áp dụng của từng nhân viên: ghi đè riêng, không có thì theo chức vụ.
    async allowancesCurrent(query) {
      const { asOf, employees, itemsOf, policyOf } = await currentContext('allowances', query);
      return employees.map((emp) => {
        const own = itemsOf(emp.user_id);
        const current = latestAsOf(own, asOf);
        const policy = policyOf(emp.position_id);
        return {
          user: toSalaryUser(emp),
          current: current && toAllowance(current),
          historyCount: own.length,
          effective: current ? { value: num(current.amount), source: 'USER' }
            : policy ? { value: num(policy.allowance), source: 'POSITION' } : { value: null, source: 'NONE' },
        };
      });
    },
    listAllowances: allowances.list,
    createAllowance: allowances.create,
    updateAllowance: allowances.update,
    deleteAllowance: allowances.remove,

    // ------------------------------------------------------------ thưởng chuyên cần
    // Thưởng chuyên cần đang áp dụng: ghi đè riêng -> chức vụ (nếu khác null) -> kỳ công chứa ngày asOf.
    async attendanceBonusesCurrent(query) {
      const { asOf, repo, employees, itemsOf, policyOf } = await currentContext('attendanceBonuses', query);
      const period = await repo.findPeriodOn(asOf);
      return employees.map((emp) => {
        const current = latestAsOf(itemsOf(emp.user_id), asOf);
        const policy = policyOf(emp.position_id);
        let effective = { value: null, source: 'NONE' };
        if (current) effective = { value: num(current.bonus_amount), source: 'USER' };
        else if (policy?.attendance_bonus != null) effective = { value: num(policy.attendance_bonus), source: 'POSITION' };
        else if (period) effective = { value: num(period.bonus_amount), source: 'PERIOD' };
        return { user: toSalaryUser(emp), current: current ? toAttendanceBonus(current).bonusAmount : null, effective };
      });
    },
    listAttendanceBonuses: attendanceBonuses.list,
    createAttendanceBonus: attendanceBonuses.create,
    updateAttendanceBonus: attendanceBonuses.update,
    deleteAttendanceBonus: attendanceBonuses.remove,

    // ------------------------------------------------------------ chính sách chức vụ
    // Mỗi chức vụ đang dùng kèm chính sách có hiệu lực tại asOf (chưa có -> policy null).
    async positionPoliciesCurrent(query) {
      const { asOf = today() } = parseOrThrow(asOfQuerySchema, query ?? {}, 'Invalid query.');
      const repo = repository();
      const [positions, policyOf] = await Promise.all([repo.listPositions(), policiesAsOf(repo, asOf)]);
      return positions.map((pos) => {
        const policy = policyOf(pos.position_id);
        return { position: toPosition(pos), policy: policy && toPositionPolicy(policy) };
      });
    },

    // Lịch sử chính sách của một chức vụ (positionId bắt buộc).
    async listPositionPolicies(query) {
      const { positionId } = parseOrThrow(positionFilterSchema, query ?? {}, 'Invalid query.');
      return (await repository().listPolicies({ positionId })).map(toPositionPolicy);
    },

    // Thêm chính sách cho chức vụ; trùng ngày hiệu lực -> 409 POSITION_POLICY_EXISTS.
    async createPositionPolicy(actorId, input) {
      const data = parseOrThrow(positionPolicyCreateSchema, input ?? {}, 'Invalid position policy.');
      try {
        const row = await transaction(async (client) => {
          const repo = repository(client);
          if (!(await repo.findPosition(data.positionId)))
            throw new AppError(404, 'POSITION_NOT_FOUND', 'Position not found.', [{ field: 'positionId', message: 'Position not found.' }]);
          const rowId = await repo.insertPolicy({
            position_id: data.positionId, weekday_rate: data.weekdayRate, sunday_rate: data.sundayRate,
            allowance: data.allowance, attendance_bonus: data.attendanceBonus, effective_date: data.effectiveDate,
            note: data.note ?? null, created_by: actorId, updated_by: actorId,
          });
          return repo.findPolicy(rowId);
        });
        log.operation('CREATE', 'salary_position_policy', { id: Number(row.policy_id), positionId: Number(data.positionId) });
        return toPositionPolicy(row);
      } catch (error) {
        if (isUnique(error)) throw policyExists();
        throw error;
      }
    },

    // Sửa chính sách chức vụ (không đổi được chức vụ); trùng ngày hiệu lực -> 409.
    async updatePositionPolicy(actorId, rawId, input) {
      const rowId = parseId(rawId, 'position policy');
      const data = parseOrThrow(positionPolicyUpdateSchema, input ?? {}, 'Invalid position policy.');
      try {
        const row = await transaction(async (client) => {
          const repo = repository(client);
          if (!(await repo.findPolicy(rowId))) throw policyNotFound();
          await repo.updatePolicy(rowId, {
            weekday_rate: data.weekdayRate, sunday_rate: data.sundayRate, allowance: data.allowance,
            attendance_bonus: data.attendanceBonus, effective_date: data.effectiveDate, note: data.note, updated_by: actorId,
          });
          return repo.findPolicy(rowId);
        });
        log.operation('UPDATE', 'salary_position_policy', { id: Number(rowId) });
        return toPositionPolicy(row);
      } catch (error) {
        if (isUnique(error)) throw policyExists();
        throw error;
      }
    },

    // Xóa cứng một chính sách chức vụ.
    async deletePositionPolicy(rawId) {
      const rowId = parseId(rawId, 'position policy');
      await transaction(async (client) => {
        const repo = repository(client);
        if (!(await repo.findPolicy(rowId))) throw policyNotFound();
        await repo.deletePolicy(rowId);
      });
      log.operation('DELETE', 'salary_position_policy', { id: Number(rowId) });
    },
  };
}
