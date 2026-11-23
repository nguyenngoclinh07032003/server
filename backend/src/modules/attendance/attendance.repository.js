import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Thời gian trong DB là UTC không múi giờ -> so với now() AT TIME ZONE 'UTC'.
const NOW = "(now() AT TIME ZONE 'UTC')";
// Các role phải chấm công (dạng danh sách SQL).
const CLOCKING = "('MANAGER', 'OFFICE_STAFF', 'TECHNICIAN')";

/**
 * Date -> chuỗi UTC 'YYYY-MM-DD HH:MM:SS.mmm'. BẮT BUỘC: replacements của Sequelize định dạng Date theo
 * giờ MÁY (máy +07:00 -> ghi lệch 7 tiếng vào cột TIMESTAMP WITHOUT TIME ZONE vốn lưu UTC).
 */
const utc = (value) => (value instanceof Date ? value.toISOString().replace('T', ' ').replace('Z', '') : value);
// Áp utc() cho mọi tham số của câu SQL.
const utcParams = (params = {}) => Object.fromEntries(Object.entries(params).map(([key, value]) => [key, utc(value)]));

// Cột được phép ghi theo bảng (chặn mass assignment: chỉ các khóa này vào SQL).
const COLUMNS = {
  work_shift: new Set(['shift_code', 'shift_name', 'start_time', 'end_time', 'sort_order', 'is_active', 'created_by', 'updated_by']),
  attendance_day: new Set(['is_day_off', 'note']),
  attendance_entry: new Set(['attendance_id', 'entry_type', 'shift_id', 'technician_shift_id', 'shift_code', 'shift_name',
    'start_time', 'end_time', 'source', 'status', 'checked_in_at', 'check_in_latitude', 'check_in_longitude',
    'check_in_accuracy_m', 'check_in_distance_m', 'outside_office_area', 'employee_note', 'recorded_by',
    'approved_by', 'approved_at', 'reject_reason']),
  attendance_period: new Set(['pay_month', 'pay_year', 'period_start', 'period_end', 'min_shifts_for_bonus', 'bonus_amount',
    'max_errors_for_allowance', 'count_sunday_in_bonus', 'note', 'created_by', 'updated_by']),
  employee_violation: new Set(['user_id', 'violation_date', 'fine_amount', 'description', 'recorded_by']),
  leave_request: new Set(['user_id', 'leave_date', 'shift_id', 'reason', 'status', 'is_paid', 'recorded_by', 'cancelled_by',
    'cancelled_at', 'cancel_reason']),
};
// Tên cột khóa chính của từng bảng.
const ID_COLUMN = { work_shift: 'shift_id', attendance_day: 'attendance_id', attendance_entry: 'entry_id',
  attendance_period: 'period_id', employee_violation: 'violation_id', leave_request: 'leave_id' };

// Lọc fields chỉ giữ cột được phép của bảng; bỏ giá trị undefined (null vẫn giữ để ghi NULL).
function pick(table, fields) {
  const entries = Object.entries(fields).filter(([key, value]) => COLUMNS[table].has(key) && value !== undefined);
  return { keys: entries.map(([key]) => key), values: Object.fromEntries(entries) };
}

// Người + chức vụ hiển thị trên lưới / danh sách.
const USER_COLUMNS = `ua.user_id, ua.username, ua.employee_code, ua.account_status, r.role_code,
  COALESCE(ui.full_name, ua.username) AS full_name, pos.name AS position_name`;
const USER_JOIN = `JOIN hrmss.role r ON r.role_id = ua.role_id
  LEFT JOIN hrmss.user_information ui ON ui.user_id = ua.user_id
  LEFT JOIN hrmss."position" pos ON pos.position_id = ui.position_id`;

// Đơn nghỉ kèm người (role, tên) và ca (mã, tên, giờ).
const LEAVE_SELECT = `SELECT l.*, to_char(l.leave_date, 'YYYY-MM-DD') AS leave_date, ${USER_COLUMNS},
  s.shift_code, s.shift_name, to_char(s.start_time, 'HH24:MI') AS start_hhmm, to_char(s.end_time, 'HH24:MI') AS end_hhmm
  FROM hrmss.leave_request l JOIN hrmss.work_shift s ON s.shift_id = l.shift_id
  JOIN hrmss.user_account ua ON ua.user_id = l.user_id ${USER_JOIN}`;

// Ca văn phòng kèm giờ 'HH:mm' và số lượt chấm đã dùng ca này.
const SHIFT_SELECT = `SELECT s.*, to_char(s.start_time, 'HH24:MI') AS start_hhmm, to_char(s.end_time, 'HH24:MI') AS end_hhmm,
  (SELECT count(*)::int FROM hrmss.attendance_entry e WHERE e.shift_id = s.shift_id) AS attendance_count
  FROM hrmss.work_shift s`;

// Ca đã chấm kèm thông tin ngày công (người, ngày, khóa, nghỉ).
const ENTRY_SELECT = `SELECT e.*, d.user_id, to_char(d.work_date, 'YYYY-MM-DD') AS work_date, d.is_locked, d.is_day_off
  FROM hrmss.attendance_entry e JOIN hrmss.attendance_day d ON d.attendance_id = e.attendance_id`;

// Truy vấn chấm công / ca / kỳ công / vi phạm. Chỉ SQL tham số hóa; service quyết định nghiệp vụ.
export function createAttendanceRepository(context) {
  const { options, database } = ormContext(context);
  // Có transaction thì mới thêm FOR UPDATE / LOCK TABLE.
  const tx = Boolean(options.transaction);
  // Chạy SELECT, trả mảng dòng.
  const select = (sql, replacements = {}) =>
    database.query(sql, { ...options, replacements: utcParams(replacements), type: QueryTypes.SELECT });
  // Chạy SELECT, trả dòng đầu hoặc null.
  const one = async (sql, replacements) => (await select(sql, replacements))[0] ?? null;
  // Chạy lệnh ghi, trả các dòng RETURNING (nếu có).
  const write = async (sql, replacements = {}) => {
    const [rows] = await database.query(sql, { ...options, replacements: utcParams(replacements) });
    return rows;
  };
  // Thêm một dòng (chỉ cột cho phép), trả ID mới.
  const insert = async (table, fields) => {
    const { keys, values } = pick(table, fields);
    const rows = await write(`INSERT INTO hrmss.${table} (${keys.join(', ')}) VALUES (${keys.map((k) => `:${k}`).join(', ')})
      RETURNING ${ID_COLUMN[table]}`, values);
    return rows[0][ID_COLUMN[table]];
  };
  // Sửa dòng theo ID (chỉ cột cho phép), tự đặt updated_at; không có cột nào để sửa thì không làm gì.
  const update = async (table, rowId, fields) => {
    const { keys, values } = pick(table, fields);
    if (keys.length === 0) return;
    await write(`UPDATE hrmss.${table} SET ${keys.map((k) => `${k} = :${k}`).join(', ')}, updated_at = ${NOW}
      WHERE ${ID_COLUMN[table]} = :rowId`, { ...values, rowId });
  };
  // Xóa cứng một dòng theo ID.
  const remove = (table, rowId) => write(`DELETE FROM hrmss.${table} WHERE ${ID_COLUMN[table]} = :rowId`, { rowId });

  return {
    // ---------------------------------------------------------------- người
    // Khóa tài khoản: hai lần bấm cùng lúc chạy tuần tự.
    lockUser(userId) {
      return one(`SELECT ${USER_COLUMNS} FROM hrmss.user_account ua ${USER_JOIN}
        WHERE ua.user_id = :userId${tx ? ' FOR UPDATE OF ua' : ''}`, { userId });
    },

    // Một tài khoản kèm role / chức vụ (không khóa, không lọc role); không có -> null.
    findStaff(userId) {
      return one(`SELECT ${USER_COLUMNS} FROM hrmss.user_account ua ${USER_JOIN} WHERE ua.user_id = :userId`, { userId });
    },

    // Nhân sự chấm công cho lưới: đang hoạt động, hoặc đã nghỉ nhưng có công trong khoảng ngày.
    listStaff({ from, to, userId = null }) {
      return select(`SELECT ${USER_COLUMNS} FROM hrmss.user_account ua ${USER_JOIN}
        WHERE r.role_code IN ${CLOCKING}
          AND (CAST(:userId AS BIGINT) IS NULL OR ua.user_id = CAST(:userId AS BIGINT))
          AND (ua.account_status = 'ACTIVE' OR EXISTS (SELECT 1 FROM hrmss.attendance_day d
            WHERE d.user_id = ua.user_id AND d.work_date BETWEEN :from AND :to))
        ORDER BY COALESCE(ui.full_name, ua.username), ua.user_id`, { from, to, userId });
    },

    // ----------------------------------------------------------------- ca
    // Toàn bộ danh mục ca, theo thứ tự hiển thị.
    listShifts() {
      return select(`${SHIFT_SELECT} ORDER BY s.sort_order, s.start_time, s.shift_id`);
    },

    // Một ca theo ID; không có -> null.
    findShift(shiftId) {
      return one(`${SHIFT_SELECT} WHERE s.shift_id = :shiftId`, { shiftId });
    },

    insertShift: (fields) => insert('work_shift', fields),
    updateShift: (shiftId, fields) => update('work_shift', shiftId, fields),
    deleteShift: (shiftId) => remove('work_shift', shiftId),

    // Thứ tự cho ca mới: lớn nhất hiện có + 10.
    async nextSortOrder() {
      const row = await one('SELECT COALESCE(max(sort_order), 0) + 10 AS next FROM hrmss.work_shift');
      return Number(row.next);
    },

    // ------------------------------------------------------------ ca thợ
    // Ca thợ AVAILABLE BẮT ĐẦU trong ngày VN `day`.
    technicianShiftsOn(userId, day) {
      return select(`SELECT shift_id, technician_id, starts_at, ends_at, shift_status FROM hrmss.technician_shift
        WHERE technician_id = :userId AND shift_status = 'AVAILABLE'
          AND ((starts_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = CAST(:day AS DATE)
        ORDER BY starts_at, shift_id`, { userId, day });
    },

    // Một ca thợ kèm ngày bắt đầu theo giờ VN (start_day); không có -> null.
    findTechnicianShift(shiftId) {
      return one(`SELECT shift_id, technician_id, starts_at, ends_at, shift_status,
          to_char(((starts_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS start_day
        FROM hrmss.technician_shift WHERE shift_id = :shiftId`, { shiftId });
    },

    // ------------------------------------------------------------- ngày
    // Lấy (tạo nếu chưa có) dòng ngày của người, khóa dòng trong transaction.
    async ensureDay(userId, day) {
      await write(`INSERT INTO hrmss.attendance_day (user_id, work_date) VALUES (:userId, :day)
        ON CONFLICT (user_id, work_date) DO NOTHING`, { userId, day });
      return one(`SELECT *, to_char(work_date, 'YYYY-MM-DD') AS work_date FROM hrmss.attendance_day
        WHERE user_id = :userId AND work_date = :day${tx ? ' FOR UPDATE' : ''}`, { userId, day });
    },

    // Một ngày công kèm role của người; trong transaction thì khóa dòng ngày. Không có -> null.
    findDay(dayId) {
      return one(`SELECT d.*, to_char(d.work_date, 'YYYY-MM-DD') AS work_date, r.role_code
        FROM hrmss.attendance_day d JOIN hrmss.user_account ua ON ua.user_id = d.user_id JOIN hrmss.role r ON r.role_id = ua.role_id
        WHERE d.attendance_id = :dayId${tx ? ' FOR UPDATE OF d' : ''}`, { dayId });
    },

    updateDay: (dayId, fields) => update('attendance_day', dayId, fields),
    deleteDay: (dayId) => remove('attendance_day', dayId),

    // Đếm số ca đã chấm trong một ngày công (tùy chọn bỏ ca bị từ chối).
    countEntries(dayId, { excludeRejected = false } = {}) {
      return one(`SELECT count(*)::int AS n FROM hrmss.attendance_entry WHERE attendance_id = :dayId
        ${excludeRejected ? "AND status <> 'rejected'" : ''}`, { dayId }).then((row) => row.n);
    },

    // Ca đã chấm của người trong ngày (để báo alreadyRecorded / chặn trùng).
    recordedOn(userId, day) {
      return select(`SELECT e.entry_type, e.shift_id, e.technician_shift_id FROM hrmss.attendance_entry e
        JOIN hrmss.attendance_day d ON d.attendance_id = e.attendance_id
        WHERE d.user_id = :userId AND d.work_date = :day`, { userId, day });
    },

    // Ca thợ này đã được chấm chưa (mỗi ca thợ chỉ chấm một lần).
    async technicianShiftRecorded(technicianShiftId) {
      return Boolean(await one('SELECT 1 AS x FROM hrmss.attendance_entry WHERE technician_shift_id = :id', { id: technicianShiftId }));
    },

    // -------------------------------------------------------------- ca đã chấm
    insertEntry: (fields) => insert('attendance_entry', fields),
    updateEntry: (entryId, fields) => update('attendance_entry', entryId, fields),
    deleteEntry: (entryId) => remove('attendance_entry', entryId),

    // Một ca đã chấm, phải thuộc đúng ngày công; trong transaction thì khóa dòng. Không có -> null.
    findEntry(dayId, entryId) {
      return one(`${ENTRY_SELECT} WHERE e.entry_id = :entryId AND e.attendance_id = :dayId${tx ? ' FOR UPDATE OF e' : ''}`,
        { dayId, entryId });
    },

    // Ngày + ca trong khoảng ngày cho lưới (theo danh sách người).
    gridDays({ from, to, userIds }) {
      if (userIds.length === 0) return Promise.resolve([]);
      return select(`SELECT d.attendance_id, d.user_id, to_char(d.work_date, 'YYYY-MM-DD') AS work_date, d.is_day_off,
          d.is_locked, d.note, e.entry_id, e.entry_type, e.shift_id, e.technician_shift_id, e.shift_code, e.shift_name,
          e.start_time, e.end_time, e.source, e.status, e.checked_in_at, e.recorded_by, e.approved_by, e.approved_at,
          e.reject_reason, e.check_in_latitude, e.check_in_longitude, e.check_in_accuracy_m, e.check_in_distance_m,
          e.outside_office_area, e.employee_note
        FROM hrmss.attendance_day d LEFT JOIN hrmss.attendance_entry e ON e.attendance_id = d.attendance_id
        WHERE d.user_id IN (:userIds) AND d.work_date BETWEEN :from AND :to
        ORDER BY d.user_id, d.work_date, e.start_time NULLS LAST, e.entry_id`, { from, to, userIds });
    },

    // Ca chờ duyệt (cũ trước), kèm người.
    pendingEntries({ outsideOnly = false, limit }) {
      return select(`SELECT e.*, d.user_id, to_char(d.work_date, 'YYYY-MM-DD') AS work_date, ${USER_COLUMNS}
        FROM hrmss.attendance_entry e
        JOIN hrmss.attendance_day d ON d.attendance_id = e.attendance_id
        JOIN hrmss.user_account ua ON ua.user_id = d.user_id ${USER_JOIN}
        WHERE e.status = 'pending' AND NOT d.is_locked AND (NOT :outsideOnly OR e.outside_office_area)
        ORDER BY d.work_date, e.start_time, e.entry_id LIMIT :limit`, { outsideOnly, limit });
    },

    // ------------------------------------------------------------- kỳ công
    // Khóa bảng kỳ công trong transaction: hai lần tạo / sửa song song không lọt kỳ chồng ngày.
    async lockPeriods() {
      if (tx) await write('LOCK TABLE hrmss.attendance_period IN SHARE ROW EXCLUSIVE MODE');
    },

    // Danh sách kỳ công (lọc theo năm nếu có), mới nhất trước; ngày trả dạng chuỗi YYYY-MM-DD.
    listPeriods(year = null) {
      return select(`SELECT p.*, to_char(p.period_start, 'YYYY-MM-DD') AS period_start, to_char(p.period_end, 'YYYY-MM-DD') AS period_end
        FROM hrmss.attendance_period p WHERE (CAST(:year AS INT) IS NULL OR p.pay_year = CAST(:year AS INT))
        ORDER BY p.pay_year DESC, p.pay_month DESC`, { year });
    },

    // Một kỳ công theo ID; không có -> null.
    findPeriod(periodId) {
      return one(`SELECT p.*, to_char(p.period_start, 'YYYY-MM-DD') AS period_start, to_char(p.period_end, 'YYYY-MM-DD') AS period_end
        FROM hrmss.attendance_period p WHERE p.period_id = :periodId`, { periodId });
    },

    // Kỳ công của tháng / năm trả lương; không có -> null.
    findPeriodByMonth(month, year) {
      return one(`SELECT p.*, to_char(p.period_start, 'YYYY-MM-DD') AS period_start, to_char(p.period_end, 'YYYY-MM-DD') AS period_end
        FROM hrmss.attendance_period p WHERE p.pay_month = :month AND p.pay_year = :year`, { month, year });
    },

    // Kỳ khác giao ngày với [start, end].
    overlappingPeriod(start, end, exceptId = null) {
      return one(`SELECT period_id, pay_month, pay_year FROM hrmss.attendance_period
        WHERE period_start <= :end AND period_end >= :start
          AND (CAST(:exceptId AS BIGINT) IS NULL OR period_id <> CAST(:exceptId AS BIGINT)) LIMIT 1`, { start, end, exceptId });
    },

    insertPeriod: (fields) => insert('attendance_period', fields),
    updatePeriod: (periodId, fields) => update('attendance_period', periodId, fields),
    deletePeriod: (periodId) => remove('attendance_period', periodId),

    // ------------------------------------------------------------- vi phạm
    // Vi phạm kèm người bị ghi và người ghi; mọi bộ lọc đều tùy chọn (null = bỏ qua).
    listViolations({ from = null, to = null, userId = null, violationId = null }) {
      return select(`SELECT v.*, to_char(v.violation_date, 'YYYY-MM-DD') AS violation_date, ${USER_COLUMNS},
          rb.username AS recorder_username, COALESCE(rbi.full_name, rb.username) AS recorder_name
        FROM hrmss.employee_violation v
        JOIN hrmss.user_account ua ON ua.user_id = v.user_id ${USER_JOIN}
        LEFT JOIN hrmss.user_account rb ON rb.user_id = v.recorded_by
        LEFT JOIN hrmss.user_information rbi ON rbi.user_id = v.recorded_by
        WHERE (CAST(:from AS DATE) IS NULL OR v.violation_date >= CAST(:from AS DATE))
          AND (CAST(:to AS DATE) IS NULL OR v.violation_date <= CAST(:to AS DATE))
          AND (CAST(:userId AS BIGINT) IS NULL OR v.user_id = CAST(:userId AS BIGINT))
          AND (CAST(:violationId AS BIGINT) IS NULL OR v.violation_id = CAST(:violationId AS BIGINT))
        ORDER BY v.violation_date DESC, v.violation_id DESC`, { from, to, userId, violationId });
    },

    // Một vi phạm kèm role của người bị ghi (để xét phạm vi); trong transaction thì khóa dòng.
    findViolation(violationId) {
      return one(`SELECT v.*, to_char(v.violation_date, 'YYYY-MM-DD') AS violation_date, r.role_code
        FROM hrmss.employee_violation v JOIN hrmss.user_account ua ON ua.user_id = v.user_id JOIN hrmss.role r ON r.role_id = ua.role_id
        WHERE v.violation_id = :violationId${tx ? ' FOR UPDATE OF v' : ''}`, { violationId });
    },

    insertViolation: (fields) => insert('employee_violation', fields),
    updateViolation: (violationId, fields) => update('employee_violation', violationId, fields),
    deleteViolation: (violationId) => remove('employee_violation', violationId),

    // ------------------------------------------------- lịch ca NVVP + xin nghỉ
    // Ca cố định của NVVP (theo mã, đang bật), theo thứ tự hiển thị.
    officeScheduleShifts(codes) {
      return select(`${SHIFT_SELECT} WHERE s.is_active AND s.shift_code IN (:codes) ORDER BY s.sort_order, s.start_time`, { codes });
    },

    insertLeave: (fields) => insert('leave_request', fields),
    updateLeave: (leaveId, fields) => update('leave_request', leaveId, fields),

    // Một đơn nghỉ kèm người + ca; trong transaction thì khóa dòng đơn. Không có -> null.
    findLeave(leaveId) {
      return one(`${LEAVE_SELECT} WHERE l.leave_id = :leaveId${tx ? ' FOR UPDATE OF l' : ''}`, { leaveId });
    },

    // Lần nghỉ theo bộ lọc (null = bỏ qua), ngày mới trước; tối đa `limit` dòng.
    listLeaves({ status = null, from = null, to = null, userId = null, limit = 500 }) {
      return select(`${LEAVE_SELECT}
        WHERE (CAST(:status AS TEXT) IS NULL OR l.status = CAST(:status AS TEXT))
          AND (CAST(:from AS DATE) IS NULL OR l.leave_date >= CAST(:from AS DATE))
          AND (CAST(:to AS DATE) IS NULL OR l.leave_date <= CAST(:to AS DATE))
          AND (CAST(:userId AS BIGINT) IS NULL OR l.user_id = CAST(:userId AS BIGINT))
        ORDER BY l.leave_date DESC, s.sort_order, l.leave_id DESC LIMIT :limit`, { status, from, to, userId, limit });
    },

    // Lần nghỉ đang hiệu lực của người trong khoảng ngày (vẽ lịch, chặn trùng, chặn vào ca).
    activeLeaves(userId, from, to) {
      return select(`SELECT leave_id, shift_id, status, is_paid, to_char(leave_date, 'YYYY-MM-DD') AS leave_date
        FROM hrmss.leave_request WHERE user_id = :userId AND status = 'ACTIVE'
          AND leave_date BETWEEN CAST(:from AS DATE) AND CAST(:to AS DATE)`, { userId, from, to });
    },

    // Số ca nghỉ CÓ LƯƠNG đang hiệu lực của người trong khoảng ngày (gọi sau lockUser để đếm đúng khi ghi song song).
    async countPaidLeaves(userId, from, to) {
      const row = await one(`SELECT count(*)::int AS n FROM hrmss.leave_request WHERE user_id = :userId
        AND status = 'ACTIVE' AND is_paid AND leave_date BETWEEN CAST(:from AS DATE) AND CAST(:to AS DATE)`, { userId, from, to });
      return row.n;
    },
  };
}
