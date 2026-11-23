import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Ngày lễ (bảng public_holiday, không có Sequelize model): SQL tham số hóa, ngày trả dạng 'YYYY-MM-DD'.
export function createHolidaysRepository(context) {
  const { options, database } = ormContext(context);
  // Chạy SELECT, trả mảng dòng.
  const select = (sql, replacements = {}) => database.query(sql, { ...options, replacements, type: QueryTypes.SELECT });
  const COLS = "to_char(holiday_date, 'YYYY-MM-DD') AS holiday_date, holiday_name";

  return {
    // Ngày lễ trong khoảng [from, to], tăng dần.
    list({ from, to }) {
      return select(`SELECT ${COLS} FROM hrmss.public_holiday
        WHERE holiday_date BETWEEN CAST(:from AS DATE) AND CAST(:to AS DATE) ORDER BY holiday_date`, { from, to });
    },

    // Một ngày lễ; không có -> null.
    async find(day) {
      const rows = await select(`SELECT ${COLS} FROM hrmss.public_holiday WHERE holiday_date = CAST(:day AS DATE)`, { day });
      return rows[0] ?? null;
    },

    // Thêm ngày lễ; trả false nếu ngày đó đã có (không ghi đè).
    async insert({ day, name, createdBy }) {
      const [rows] = await database.query(`INSERT INTO hrmss.public_holiday (holiday_date, holiday_name, created_by)
        VALUES (CAST(:day AS DATE), :name, :createdBy) ON CONFLICT (holiday_date) DO NOTHING RETURNING holiday_date`,
      { ...options, replacements: { day, name, createdBy } });
      return rows.length > 0;
    },

    // Xóa ngày lễ; trả số dòng đã xóa.
    async remove(day) {
      const [rows] = await database.query('DELETE FROM hrmss.public_holiday WHERE holiday_date = CAST(:day AS DATE) RETURNING holiday_date',
        { ...options, replacements: { day } });
      return rows.length;
    },
  };
}
