import { createPermissionRepository } from './permission.repository.js';
import { createRoleRepository } from './role.repository.js';
import { accessControl as defaultAccessControl } from './access-control.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { withTransaction } from '../../db/transaction.js';
import { logger } from '../../shared/utils/logger.js';
import {
  LOCKED_PERMISSION_ROLE,
  SELF_LOCKOUT_PERMISSION,
  SYSTEM_ROLE_CODES,
} from '../../shared/constants/permissions.js';
import {
  createRoleSchema,
  roleIdParamSchema,
  setRolePermissionsSchema,
  updateRoleSchema,
} from './role.validator.js';

const log = logger.child('RoleService');

const parseRoleId = (id) => parseOrThrow(roleIdParamSchema, { id }, 'ID vai trò không hợp lệ.', 'id').id;
const roleNotFound = () => new AppError(404, 'ROLE_NOT_FOUND', 'Không tìm thấy vai trò.');
const cleanText = (value) => (value === null || value === undefined ? value : sanitizeRichText(value));

/**
 * Vai trò và ma trận quyền - màn hình /settings/roles.
 *
 * ĐÂY LÀ MODULE NGUY HIỂM NHẤT HỆ THỐNG: nó không quản lý dữ liệu nghiệp vụ mà quản lý AI
 * ĐƯỢC LÀM GÌ với mọi dữ liệu khác. Các luật bảo vệ, mỗi luật chặn một cách tự bắn vào chân:
 *
 *   vai trò hệ thống        5 role gốc không xóa được; nghiệp vụ dựa vào role_code của chúng
 *   ma trận ADMIN bị khóa   ADMIN là đường vào lại cuối cùng khi cấu hình quyền sai
 *   chống tự khóa cửa       không tự gỡ role.permission.manage khỏi role của CHÍNH MÌNH
 *   chống leo thang         không cấp thêm quyền mà chính mình không có (trừ ADMIN)
 *   còn người giữ           không xóa role đang có tài khoản - một nút bấm làm cả phòng mất quyền
 *
 * MỌI thay đổi quyền phải xóa cache của AccessControl, NGAY TRONG transaction: Redis lỗi thì
 * rollback, không để DB đã gỡ quyền mà hệ thống vẫn cấp quyền tới một tiếng.
 *
 * actor = { userId, roleCode, permissions: Set<string> } lấy từ req.auth.
 */
export function createRoleService({
  permissionRepository = createPermissionRepository,
  roleRepository = createRoleRepository,
  transaction = withTransaction,
  accessControl = defaultAccessControl,
} = {}) {
  async function loadRole(roleId) {
    const role = await permissionRepository().findRoleById(roleId);
    if (!role) throw roleNotFound();
    return role;
  }

  function assertNotSystem(role, action) {
    if (!SYSTEM_ROLE_CODES.includes(role.role_code)) return;
    throw new AppError(409, 'ROLE_IS_SYSTEM',
      `Không thể ${action} vai trò hệ thống ${role.role_code}: nghiệp vụ của hệ thống dựa vào vai trò này.`);
  }

  function assertPermissionsEditable(role) {
    if (role.role_code !== LOCKED_PERMISSION_ROLE) return;
    throw new AppError(409, 'ROLE_PERMISSIONS_LOCKED',
      'Không sửa được quyền của ADMIN qua API: đây là đường vào lại cuối cùng khi cấu hình quyền sai.');
  }

  async function assertPermissionsExist(repo, permissionIds) {
    const found = new Set(await repo.findExistingPermissionIds(permissionIds));
    const missing = permissionIds.filter((id) => !found.has(id));
    if (missing.length > 0)
      throw new AppError(404, 'PERMISSION_NOT_FOUND', `Không tìm thấy quyền: ${missing.join(', ')}.`);
  }

  /**
   * Không cấp THÊM quyền mà người thao tác không có. Giữ nguyên quyền role đang có thì được
   * (re-save ma trận không bị chặn). ADMIN được miễn: ADMIN là cấp cao nhất của hệ thống.
   */
  async function assertNoEscalation(repo, actor, currentCodes, nextIds) {
    if (actor.roleCode === LOCKED_PERMISSION_ROLE) return;
    const nextCodes = await repo.findPermissionCodesByIds(nextIds);
    const added = nextCodes.filter((code) => !currentCodes.includes(code));
    const notHeld = added.filter((code) => !actor.permissions.has(code));
    if (notHeld.length > 0)
      throw new AppError(403, 'PERMISSION_ESCALATION', 'Không thể cấp quyền mà chính bạn không có.');
  }

  /**
   * Kịch bản có thật: người quản trị bỏ nhầm một ô trên ma trận của CHÍNH role mình rồi bấm
   * Lưu. Từ giây đó họ không mở lại được màn hình này. Chỉ chặn đúng role mình đang giữ.
   */
  async function assertNotSelfLockout(repo, actor, role, nextIds) {
    if (actor.roleCode !== role.role_code) return;
    const nextCodes = await repo.findPermissionCodesByIds(nextIds);
    if (nextCodes.includes(SELF_LOCKOUT_PERMISSION)) return;
    throw new AppError(409, 'ROLE_SELF_LOCKOUT',
      `Không gỡ được quyền ${SELF_LOCKOUT_PERMISSION} khỏi vai trò bạn đang giữ - bạn sẽ tự khóa mình khỏi màn hình này.`);
  }

  /** Xóa cache trong transaction (lỗi -> rollback) và lần nữa sau commit (chặn đua đọc-ghi). */
  async function invalidateAfterCommit(roleCode) {
    try {
      await accessControl.invalidateRole(roleCode);
    } catch (error) {
      log.error(`Failed to invalidate permission cache for role ${roleCode} after commit`, error);
    }
  }

  function translateWrite(error) {
    if (error?.name === 'SequelizeUniqueConstraintError' || error?.parent?.code === '23505')
      return new AppError(409, 'ROLE_CODE_EXISTS', 'Mã vai trò đã tồn tại.');
    return error;
  }

  return {
    // ------------------------------------------------------------------ đọc

    async listRoles() {
      const roles = await permissionRepository().listRolesWithPermissions();
      return roles.map(withFlags);
    },

    async getRoleDetail(id) {
      return withFlags(await loadRole(parseRoleId(id)));
    },

    async listPermissions() {
      return permissionRepository().listAllPermissions();
    },

    async listRolePermissions(query = {}) {
      if (query.grouped === 'true' || query.by_role === 'true') return this.listRoles();
      return permissionRepository().listAllPermissions();
    },

    // ------------------------------------------------------------------- ghi

    async createRole(actor, input) {
      const data = parseOrThrow(createRoleSchema, input, 'Dữ liệu vai trò không hợp lệ.', 'body');
      const permissionIds = [...new Set(data.permission_ids ?? [])];
      let roleId;
      try {
        roleId = await transaction(async (client) => {
          const repo = roleRepository(client);
          await assertPermissionsExist(repo, permissionIds);
          await assertNoEscalation(repo, actor, [], permissionIds);
          const id = await repo.insertRole({
            roleCode: data.role_code,
            roleName: data.role_name,
            description: cleanText(data.description ?? null),
          });
          await repo.replacePermissions(id, permissionIds);
          return id;
        });
      } catch (error) {
        throw translateWrite(error);
      }
      // Không cần xóa cache: role vừa tạo chưa ai giữ và chưa có key cache.
      log.auth('ROLE_CREATED', actor.userId, `${data.role_code} with ${permissionIds.length} permission(s)`,
        { meta: { roleId, roleCode: data.role_code } });
      return withFlags(await loadRole(roleId));
    },

    async updateRole(actor, id, input) {
      const roleId = parseRoleId(id);
      const data = parseOrThrow(updateRoleSchema, input, 'Dữ liệu vai trò không hợp lệ.', 'body');
      const role = await loadRole(roleId);
      if (role.role_code === LOCKED_PERMISSION_ROLE)
        throw new AppError(409, 'ROLE_IS_SYSTEM', 'Không sửa được vai trò ADMIN qua API.');
      await roleRepository().updateRole(roleId, {
        roleName: data.role_name,
        description: data.description === undefined ? undefined : cleanText(data.description),
      });
      log.auth('ROLE_UPDATED', actor.userId, `${role.role_code} name/description`, { meta: { roleId } });
      return withFlags(await loadRole(roleId));
    },

    /**
     * Thay TOÀN BỘ danh sách quyền của một role. Thứ tự: chặn ADMIN -> kiểm quyền tồn tại ->
     * chống tự khóa -> chống leo thang -> ghi + xóa cache trong cùng transaction.
     */
    async setPermissions(actor, id, input) {
      const roleId = parseRoleId(id);
      const { permission_ids } = parseOrThrow(setRolePermissionsSchema, input, 'Danh sách quyền không hợp lệ.', 'body');
      const permissionIds = [...new Set(permission_ids)];
      const role = await loadRole(roleId);
      assertPermissionsEditable(role);
      const currentCodes = role.permissions.map((permission) => permission.code);

      const changes = await transaction(async (client) => {
        const repo = roleRepository(client);
        // Khóa dòng role: hai người cùng lưu ma trận thì lần lượt, không trộn lẫn.
        if (!(await repo.findRoleById(roleId, { forUpdate: true }))) throw roleNotFound();
        await assertPermissionsExist(repo, permissionIds);
        await assertNotSelfLockout(repo, actor, role, permissionIds);
        await assertNoEscalation(repo, actor, currentCodes, permissionIds);
        const result = await repo.replacePermissions(roleId, permissionIds);
        await accessControl.invalidateRole(role.role_code);
        return result;
      });
      await invalidateAfterCommit(role.role_code);

      // Đây là dòng log người ta đọc lại sáu tháng sau khi hỏi "ai cấp quyền này".
      log.auth('ROLE_PERMISSIONS_CHANGED', actor.userId,
        `${role.role_code}: ${currentCodes.length} -> ${permissionIds.length} permission(s), +${changes.added} -${changes.removed}, ${role.userCount} user(s) affected`,
        { meta: { roleId, roleCode: role.role_code, added: changes.added, removed: changes.removed } });
      return withFlags(await loadRole(roleId));
    },

    /** Xóa role tự tạo. Còn tài khoản giữ role thì 409 kèm số người, không tự gỡ hộ. */
    async deleteRole(actor, id) {
      const roleId = parseRoleId(id);
      const role = await loadRole(roleId);
      assertNotSystem(role, 'xóa');
      await transaction(async (client) => {
        const repo = roleRepository(client);
        if (!(await repo.findRoleById(roleId, { forUpdate: true }))) throw roleNotFound();
        const holders = await repo.countUsers(roleId);
        if (holders > 0)
          throw new AppError(409, 'ROLE_HAS_USERS',
            `Còn ${holders} tài khoản đang giữ vai trò này. Chuyển họ sang vai trò khác trước khi xóa.`);
        await repo.deleteRole(roleId);
        await accessControl.invalidateRole(role.role_code);
      });
      await invalidateAfterCommit(role.role_code);
      log.auth('ROLE_DELETED', actor.userId, role.role_code, { meta: { roleId } });
      return { role_id: roleId, deleted: true };
    },
  };
}

/** Cờ cho FE: role nào được xóa / sửa quyền, để ẩn nút thay vì chờ 409. */
function withFlags(role) {
  const isSystem = SYSTEM_ROLE_CODES.includes(role.role_code);
  return {
    ...role,
    isSystem,
    is_system: isSystem,
    permissionsLocked: role.role_code === LOCKED_PERMISSION_ROLE,
    permissions_locked: role.role_code === LOCKED_PERMISSION_ROLE,
  };
}
