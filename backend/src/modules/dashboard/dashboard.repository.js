import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Truy vấn riêng của dashboard (phần còn lại dùng lại module reports / activity-logs).
export function createDashboardRepository(context) {
  const { database, options } = ormContext(context);
  return {
    // Số tài khoản theo role và trạng thái (một truy vấn GROUP BY).
    accountCounts() {
      return database.query(`
        SELECT r.role_code, u.account_status, count(*)::int AS count
        FROM hrmss.user_account u
        JOIN hrmss.role r ON r.role_id = u.role_id
        GROUP BY r.role_code, u.account_status`, { ...options, type: QueryTypes.SELECT });
    },
  };
}
