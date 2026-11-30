import { AppError } from '../../shared/utils/app-error.js';
import { SELF_SERVICE_PERMISSIONS } from '../../shared/constants/permissions.js';
import { accessControl } from './access-control.js';

const SELF_SERVICE = new Set(SELF_SERVICE_PERMISSIONS);
const TOP_ROLE = 'ADMIN';

/**
 * Phạm vi quản lý tài khoản theo QUYỀN, thay cho luật cứng "MANAGER chỉ quản lý
 * OFFICE_STAFF/TECHNICIAN/CUSTOMER" - để role tự tạo (vd KE_TOAN) cũng dùng được.
 *
 * Người thao tác chỉ quản lý được tài khoản / gán được role nằm DƯỚI mình:
 *   - ADMIN quản lý mọi tài khoản (vẫn còn luật bảo vệ ADMIN cuối cùng ở service).
 *   - Không ai khác đụng được tài khoản ADMIN hay gán role ADMIN.
 *   - Không đụng được người CÙNG role với mình (MANAGER không khóa MANAGER khác).
 *   - Mọi quyền quản trị của role đích mình đều phải có. Quyền tự phục vụ của app (đặt đơn,
 *     nhận việc...) không tính: MANAGER không cần "nhận việc" mới quản lý được thợ.
 *
 * Với ma trận mặc định, luật này cho đúng kết quả như luật cứng cũ: MANAGER quản lý được
 * OFFICE_STAFF, TECHNICIAN, CUSTOMER; không đụng được MANAGER, ADMIN.
 *
 * actor = { roleCode, permissions: Set<string> }, quyền đọc ở CHÍNH request/transaction này.
 */
export function createAccountScope({ permissionsForRole = (code) => accessControl.forRole(code) } = {}) {
  // true nếu role đích nằm dưới người thao tác theo các luật ở trên.
  // Lưu ý: role đích không có quyền quản trị nào (vd chỉ có quyền tự phục vụ) thì luôn tính là "dưới".
  async function isBelow(actor, targetRoleCode) {
    if (actor.roleCode === TOP_ROLE) return true;
    if (!targetRoleCode || targetRoleCode === TOP_ROLE || targetRoleCode === actor.roleCode) return false;
    const targetPermissions = await permissionsForRole(targetRoleCode);
    return targetPermissions.every((code) => SELF_SERVICE.has(code) || actor.permissions.has(code));
  }

  return {
    isBelow,

    /** Ném 403 nếu có role nào trong danh sách không nằm dưới người thao tác. */
    async assertCanManage(actor, roleCodes, message = 'You do not have permission to manage accounts with this role.') {
      for (const code of roleCodes) {
        if (!(await isBelow(actor, code))) throw new AppError(403, 'FORBIDDEN', message);
      }
    },

    /** Quyền hiện tại của người thao tác (theo role đọc lại trong transaction). */
    async actorOf(account) {
      const roleCode = account.role?.role_code ?? account.role_code;
      return { roleCode, permissions: new Set(await permissionsForRole(roleCode)) };
    },
  };
}

/** Ném 403 nếu người thao tác thiếu quyền (kiểm tra lại trong transaction, không chỉ ở route). */
export function assertPermission(actor, code) {
  if (!actor.permissions.has(code)) throw new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
}
