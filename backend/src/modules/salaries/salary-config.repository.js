import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

const NOW = "(now() AT TIME ZONE 'UTC')";
// Người phải chấm công thì mới có cấu hình lương (ADMIN không chấm công).
const SALARIED = "('MANAGER', 'OFFICE_STAFF', 'TECHNICIAN')";

// Bảng ghi đè riêng theo nhân viên. Cột được phép ghi (chặn mass assignment).
export const USER_TABLES = Object.freeze({
  shiftRates: { table: 'salary_shift_rate', id: 'rate_id', columns: ['user_id', 'day_type', 'rate_per_shift', 'effective_date', 'note', 'created_by', 'updated_by'] },
  allowances: { table: 'salary_allowance', id: 'allowance_id', columns: ['user_id', 'amount', 'effective_date', 'note', 'created_by', 'updated_by'] },
  attendanceBonuses: { table: 'salary_attendance_bonus', id: 'bonus_id', columns: ['user_id', 'bonus_amount', 'effective_date', 'note', 'created_by', 'updated_by'] },
});
const POLICY = { table: 'salary_position_policy', id: 'policy_id',
  columns: ['position_id', 'weekday_rate', 'sunday_rate', 'allowance', 'attendance_bonus', 'effective_date', 'note', 'created_by', 'updated_by'] };

const EMPLOYEE_SELECT = `SELECT ua.user_id, ua.username, ua.employee_code, ua.account_status, r.role_code,
    COALESCE(ui.full_name, ua.username) AS full_name, ui.position_id, pos.name AS position_name
  FROM hrmss.user_account ua
  JOIN hrmss.role r ON r.role_id = ua.role_id
  LEFT JOIN hrmss.user_information ui ON ui.user_id = ua.user_id
  LEFT JOIN hrmss."position" pos ON pos.position_id = ui.position_id`;

// Dòng ghi đè kèm người được áp dụng + người tạo.
const itemSelect = (table) => `SELECT t.*, to_char(t.effective_date, 'YYYY-MM-DD') AS effective_ymd,
    ua.username, ua.employee_code, ua.account_status, COALESCE(ui.full_name, ua.username) AS full_name,
    pos.name AS position_name,
    cb.username AS created_by_username, COALESCE(cbi.full_name, cb.username) AS created_by_full_name
  FROM hrmss.${table} t
  JOIN hrmss.user_account ua ON ua.user_id = t.user_id
  LEFT JOIN hrmss.user_information ui ON ui.user_id = ua.user_id
  LEFT JOIN hrmss."position" pos ON pos.position_id = ui.position_id
  LEFT JOIN hrmss.user_account cb ON cb.user_id = t.created_by
  LEFT JOIN hrmss.user_information cbi ON cbi.user_id = cb.user_id`;

const POLICY_SELECT = `SELECT p.*, to_char(p.effective_date, 'YYYY-MM-DD') AS effective_ymd FROM hrmss.salary_position_policy p`;

// Truy vấn cấu hình lương. Chỉ SQL tham số hóa; service quyết định nghiệp vụ.
export function createSalaryConfigRepository(context) {
  const { options, database } = ormContext(context);
  const select = (sql, replacements = {}) => database.query(sql, { ...options, replacements, type: QueryTypes.SELECT });
  const one = async (sql, replacements) => (await select(sql, replacements))[0] ?? null;
  const write = (sql, replacements = {}) => database.query(sql, { ...options, replacements });

  const insert = async ({ table, id, columns }, fields) => {
    const keys = columns.filter((k) => fields[k] !== undefined);
    const row = await one(`INSERT INTO hrmss.${table} (${keys.join(', ')}) VALUES (${keys.map((k) => `:${k}`).join(', ')})
      RETURNING ${id} AS id`, Object.fromEntries(keys.map((k) => [k, fields[k]])));
    return row.id;
  };
  const update = async ({ table, id, columns }, rowId, fields) => {
    const keys = columns.filter((k) => fields[k] !== undefined && k !== 'created_by');
    if (keys.length === 0) return;
    await write(`UPDATE hrmss.${table} SET ${keys.map((k) => `${k} = :${k}`).join(', ')}, updated_at = ${NOW}
      WHERE ${id} = :rowId`, { ...Object.fromEntries(keys.map((k) => [k, fields[k]])), rowId });
  };
  const remove = ({ table, id }, rowId) => write(`DELETE FROM hrmss.${table} WHERE ${id} = :rowId`, { rowId });

  return {
    // -------------------------------------------------------------- nhân viên
    listEmployees({ includeInactive = false } = {}) {
      return select(`${EMPLOYEE_SELECT} WHERE r.role_code IN ${SALARIED}
        ${includeInactive ? '' : "AND ua.account_status = 'ACTIVE'"}
        ORDER BY COALESCE(ui.full_name, ua.username), ua.user_id`);
    },
    findEmployee(userId) {
      return one(`${EMPLOYEE_SELECT} WHERE ua.user_id = :userId AND r.role_code IN ${SALARIED}`, { userId });
    },

    // -------------------------------------------------------------- ghi đè riêng
    listUserItems(resource, { userId } = {}) {
      const t = USER_TABLES[resource];
      return select(`${itemSelect(t.table)} ${userId ? 'WHERE t.user_id = :userId' : ''}
        ORDER BY t.effective_date DESC, t.created_at DESC, t.${t.id} DESC`, userId ? { userId } : {});
    },
    findUserItem(resource, rowId) {
      const t = USER_TABLES[resource];
      return one(`${itemSelect(t.table)} WHERE t.${t.id} = :rowId`, { rowId });
    },
    insertUserItem: (resource, fields) => insert(USER_TABLES[resource], fields),
    updateUserItem: (resource, rowId, fields) => update(USER_TABLES[resource], rowId, fields),
    deleteUserItem: (resource, rowId) => remove(USER_TABLES[resource], rowId),

    // -------------------------------------------------------------- chức vụ
    listPositions() {
      return select(`SELECT pos.position_id, pos.name, r.role_code FROM hrmss."position" pos
        LEFT JOIN hrmss.role r ON r.role_id = pos.role_id
        WHERE pos.is_active ORDER BY pos.position_id`);
    },
    findPosition(positionId) {
      return one('SELECT position_id, name FROM hrmss."position" WHERE position_id = :positionId', { positionId });
    },
    listPolicies({ positionId } = {}) {
      return select(`${POLICY_SELECT} ${positionId ? 'WHERE p.position_id = :positionId' : ''}
        ORDER BY p.effective_date DESC, p.created_at DESC, p.policy_id DESC`, positionId ? { positionId } : {});
    },
    findPolicy(rowId) {
      return one(`${POLICY_SELECT} WHERE p.policy_id = :rowId`, { rowId });
    },
    insertPolicy: (fields) => insert(POLICY, fields),
    updatePolicy: (rowId, fields) => update(POLICY, rowId, fields),
    deletePolicy: (rowId) => remove(POLICY, rowId),

    // -------------------------------------------------------------- kỳ công chứa ngày
    findPeriodOn(day) {
      return one(`SELECT period_id, bonus_amount FROM hrmss.attendance_period
        WHERE CAST(:day AS DATE) BETWEEN period_start AND period_end ORDER BY period_start DESC LIMIT 1`, { day });
    },
  };
}
