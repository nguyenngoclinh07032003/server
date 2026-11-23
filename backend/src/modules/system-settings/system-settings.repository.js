import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

const NOW = "(now() AT TIME ZONE 'UTC')";

// Bảng hrmss.system_setting: mỗi khóa một dòng, giá trị JSONB. Chỉ SQL tham số hóa.
export function createSystemSettingsRepository(context) {
  const { options, database } = ormContext(context);

  return {
    // Đọc một khóa cấu hình; null nếu chưa có dòng.
    async get(key) {
      const rows = await database.query(
        'SELECT setting_key, setting_value, updated_by, updated_at FROM hrmss.system_setting WHERE setting_key = :key',
        { ...options, replacements: { key }, type: QueryTypes.SELECT });
      return rows[0] ?? null;
    },

    // Ghi đè giá trị (tạo dòng nếu chưa có); trả dòng sau khi ghi.
    async set(key, value, updatedBy) {
      const [rows] = await database.query(`INSERT INTO hrmss.system_setting (setting_key, setting_value, updated_by)
          VALUES (:key, CAST(:value AS JSONB), :updatedBy)
        ON CONFLICT (setting_key) DO UPDATE
          SET setting_value = EXCLUDED.setting_value, updated_by = EXCLUDED.updated_by, updated_at = ${NOW}
        RETURNING setting_key, setting_value, updated_by, updated_at`,
      { ...options, replacements: { key, value: JSON.stringify(value), updatedBy } });
      return rows[0];
    },
  };
}
