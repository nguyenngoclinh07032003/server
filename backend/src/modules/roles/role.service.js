import { createPermissionRepository } from './permission.repository.js';
import { createRoleRepository } from './role.repository.js';
import { accessControl as defaultAccessControl } from './access-control.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { logger } from '../../shared/utils/logger.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { isUniqueViolation } from '../../shared/utils/db-errors.js';
import {
  LOCKED_PERMISSION_ROLE,
  SELF_LOCKOUT_PERMISSIONS,
  SYSTEM_ROLE_CODES,
} from '../../shared/constants/permissions.js';
import {
  createRoleSchema,
  setRolePermissionsSchema,
  updateRoleSchema,
} from './role.validator.js';

const log = logger.child('RoleService');

// Mã/câu lỗi 404 khi không có vai trò.
const ROLE_NOT_FOUND = ['ROLE_NOT_FOUND', 'Role not found.'];
const cleanText = (value) => (value === null || value === undefined ? value : sanitizeRichText(value));

/**
 * Vai trò và ma trận quyền - màn hình /settings/roles.
 *
 * ĐÂY LÀ MODULE NGUY HIỂM NHẤT HỆ THỐNG: nó không quản lý dữ liệu nghiệp vụ mà quản lý AI
 * ĐƯỢC LÀM GÌ với mọi dữ liệu khác. Các luật bảo vệ, mỗi luật chặn một cách tự bắn vào chân:
 *
 *   vai trò hệ thống        5 role gốc không xóa được; nghiệp vụ dựa vào role_code của chúng
 *   ma trận ADMIN           chỉ người giữ role ADMIN sửa được; role khác (dù có quyền) thì 409
 *   chống tự khóa cửa       không tự gỡ role.read / permission.read / role.permission.manage
 *                           khỏi role của CHÍNH MÌNH (ADMIN cũng vậy)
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
  notifier = defaultNotifier,
} = {}) {
  // Base gắn với roleRepository (repo ghi trong transaction); đọc chi tiết vẫn qua permissionRepository.
  const base = createBaseService({ transaction, repository: roleRepository });
  // Kiểm tra và trả về ID vai trò từ params (400 nếu sai).
  const parseRoleId = (id) => base.parseIds({ id }, 'Invalid role ID.').id;

  // Đọc vai trò kèm quyền và số người giữ (ngoài transaction); không có thì 404.
  async function loadRole(roleId) {
    return base.orNotFound(await permissionRepository().findRoleById(roleId), ...ROLE_NOT_FOUND);
  }

  // Chặn thao tác (vd xóa) trên vai trò hệ thống, trả 409 ROLE_IS_SYSTEM.
  function assertNotSystem(role, action) {
    if (!SYSTEM_ROLE_CODES.includes(role.role_code)) return;
    throw new AppError(409, 'ROLE_IS_SYSTEM',
      `Cannot ${action} system role ${role.role_code}: system workflows depend on this role.`);
  }

  // Ma trận của ADMIN chỉ ADMIN sửa được; role khác (kể cả có role.permission.manage) thì không.
  function assertPermissionsEditable(role, actor) {
    if (role.role_code !== LOCKED_PERMISSION_ROLE || actor.roleCode === LOCKED_PERMISSION_ROLE) return;
    throw new AppError(409, 'ROLE_PERMISSIONS_LOCKED', 'Only ADMIN can change the permissions of the ADMIN role.');
  }

  // Mọi permission_id gửi lên phải có trong DB; thiếu thì 404 kèm danh sách id thiếu.
  async function assertPermissionsExist(repo, permissionIds) {
    const found = new Set(await repo.findExistingPermissionIds(permissionIds));
    const missing = permissionIds.filter((id) => !found.has(id));
    if (missing.length > 0)
      throw new AppError(404, 'PERMISSION_NOT_FOUND', `Permissions not found: ${missing.join(', ')}.`);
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
      throw new AppError(403, 'PERMISSION_ESCALATION', 'You cannot grant permissions you do not have yourself.');
  }

  /**
   * Kịch bản có thật: người quản trị bỏ nhầm một ô trên ma trận của CHÍNH role mình rồi bấm
   * Lưu. Từ giây đó họ không mở lại được màn hình này. Chỉ chặn đúng role mình đang giữ.
   */
  async function assertNotSelfLockout(repo, actor, role, nextIds) {
    if (actor.roleCode !== role.role_code) return;
    const nextCodes = await repo.findPermissionCodesByIds(nextIds);
    const missing = SELF_LOCKOUT_PERMISSIONS.filter((code) => !nextCodes.includes(code));
    if (missing.length === 0) return;
    throw new AppError(409, 'ROLE_SELF_LOCKOUT',
      `Cannot remove ${missing.join(', ')} from your own role - you would lock yourself out of the permission screen.`);
  }

  /** Xóa cache trong transaction (lỗi -> rollback) và lần nữa sau commit (chặn đua đọc-ghi). */
  async function invalidateAfterCommit(roleCode) {
    try {
      await accessControl.invalidateRole(roleCode);
    } catch (error) {
      log.error(`Failed to invalidate permission cache for role ${roleCode} after commit`, error);
    }
  }

  // Đổi lỗi trùng khóa (23505) khi tạo role thành 409 ROLE_CODE_EXISTS; lỗi khác giữ nguyên.
  function translateWrite(error) {
    if (isUniqueViolation(error))
      return new AppError(409, 'ROLE_CODE_EXISTS', 'Role code already exists.');
    return error;
  }

  return {
    // ------------------------------------------------------------------ đọc

    // Mọi vai trò kèm quyền, số người giữ và cờ cho FE (theo người xem).
    async listRoles(actor) {
      const roles = await permissionRepository().listRolesWithPermissions();
      return roles.map((role) => withFlags(role, actor));
    },

    // Chi tiết một vai trò; id sai định dạng thì 400, không có thì 404.
    async getRoleDetail(id, actor) {
      return withFlags(await loadRole(parseRoleId(id)), actor);
    },

    // Danh mục toàn bộ quyền.
    async listPermissions() {
      return permissionRepository().listAllPermissions();
    },

    // ?grouped=true hoặc ?by_role=true thì trả danh sách vai trò kèm quyền; không thì trả danh mục quyền.
    async listRolePermissions(query = {}, actor) {
      if (query.grouped === 'true' || query.by_role === 'true') return this.listRoles(actor);
      return permissionRepository().listAllPermissions();
    },

    // ------------------------------------------------------------------- ghi

    // Tạo vai trò mới (is_internal = true) kèm quyền ban đầu trong một transaction.
    // Lưu ý: vẫn kiểm tra chống leo thang — không gán cho role mới quyền mình không có (trừ ADMIN).
    async createRole(actor, input) {
      const data = parseOrThrow(createRoleSchema, input, 'Invalid role data.', 'body');
      const permissionIds = [...new Set(data.permission_ids ?? [])];
      let roleId;
      try {
        roleId = await base.inTransaction(async (repo) => {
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
      return withFlags(await loadRole(roleId), actor);
    },

    // Sửa tên/mô tả vai trò; role_code không đổi. Role ADMIN không sửa được qua API (409).
    async updateRole(actor, id, input) {
      const roleId = parseRoleId(id);
      const data = parseOrThrow(updateRoleSchema, input, 'Invalid role data.', 'body');
      const role = await loadRole(roleId);
      if (role.role_code === LOCKED_PERMISSION_ROLE)
        throw new AppError(409, 'ROLE_IS_SYSTEM', 'The ADMIN role cannot be changed via the API.');
      await base.repository().updateRole(roleId, {
        roleName: data.role_name,
        description: data.description === undefined ? undefined : cleanText(data.description),
      });
      log.auth('ROLE_UPDATED', actor.userId, `${role.role_code} name/description`, { meta: { roleId } });
      return withFlags(await loadRole(roleId), actor);
    },

    /**
     * Thay TOÀN BỘ danh sách quyền của một role. Thứ tự: chặn ADMIN -> kiểm quyền tồn tại ->
     * chống tự khóa -> chống leo thang -> ghi + xóa cache trong cùng transaction.
     */
    // Lưu ý: currentCodes đọc trước khi khóa dòng role; có thay đổi thì gửi thông báo cho người giữ role.
    async setPermissions(actor, id, input) {
      const roleId = parseRoleId(id);
      const { permission_ids } = parseOrThrow(setRolePermissionsSchema, input, 'Invalid permission list.', 'body');
      const permissionIds = [...new Set(permission_ids)];
      const role = await loadRole(roleId);
      assertPermissionsEditable(role, actor);
      const currentCodes = role.permissions.map((permission) => permission.code);

      const changes = await base.inTransaction(async (repo, client) => {
        // Khóa dòng role: hai người cùng lưu ma trận thì lần lượt, không trộn lẫn.
        base.orNotFound(await repo.findRoleById(roleId, { forUpdate: true }), ...ROLE_NOT_FOUND);
        await assertPermissionsExist(repo, permissionIds);
        await assertNotSelfLockout(repo, actor, role, permissionIds);
        await assertNoEscalation(repo, actor, currentCodes, permissionIds);
        const result = await repo.replacePermissions(roleId, permissionIds);
        await accessControl.invalidateRole(role.role_code);
        // Báo cho người đang giữ role (trừ người sửa): một thông báo cho mỗi lần lưu, liệt kê quyền thêm / gỡ.
        const nextCodes = await repo.findPermissionCodesByIds(permissionIds);
        const added = nextCodes.filter((code) => !currentCodes.includes(code));
        const removed = currentCodes.filter((code) => !nextCodes.includes(code));
        if (added.length || removed.length) {
          await notifier(client).role(roleId, {
            type: 'ROLE_PERMISSIONS_CHANGED', icon: '🔐',
            title: `Quyền của vai trò ${role.role_name ?? role.role_code} đã thay đổi`,
            body: [added.length ? `Được cấp: ${added.join(', ')}` : null, removed.length ? `Bị gỡ: ${removed.join(', ')}` : null]
              .filter(Boolean).join('. ') + '. Tải lại trang để cập nhật menu.',
          }, { except: actor.userId });
        }
        return result;
      });
      await invalidateAfterCommit(role.role_code);

      // Đây là dòng log người ta đọc lại sáu tháng sau khi hỏi "ai cấp quyền này".
      log.auth('ROLE_PERMISSIONS_CHANGED', actor.userId,
        `${role.role_code}: ${currentCodes.length} -> ${permissionIds.length} permission(s), +${changes.added} -${changes.removed}, ${role.userCount} user(s) affected`,
        { meta: { roleId, roleCode: role.role_code, added: changes.added, removed: changes.removed } });
      return withFlags(await loadRole(roleId), actor);
    },

    /** Xóa role tự tạo. Còn tài khoản giữ role thì 409 kèm số người, không tự gỡ hộ. */
    async deleteRole(actor, id) {
      const roleId = parseRoleId(id);
      const role = await loadRole(roleId);
      assertNotSystem(role, 'delete');
      await base.inTransaction(async (repo) => {
        base.orNotFound(await repo.findRoleById(roleId, { forUpdate: true }), ...ROLE_NOT_FOUND);
        const holders = await repo.countUsers(roleId);
        if (holders > 0)
          throw new AppError(409, 'ROLE_HAS_USERS',
            `${holders} account(s) still hold this role. Move them to another role before deleting.`);
        await repo.deleteRole(roleId);
        await accessControl.invalidateRole(role.role_code);
      });
      await invalidateAfterCommit(role.role_code);
      log.auth('ROLE_DELETED', actor.userId, role.role_code, { meta: { roleId } });
      return { role_id: roleId, deleted: true };
    },
  };
}

/**
 * Cờ cho FE: role nào được xóa / sửa quyền, để ẩn nút thay vì chờ 409.
 * permissions_locked tính theo NGƯỜI XEM: cột ADMIN chỉ mở với người giữ role ADMIN.
 */
function withFlags(role, viewer) {
  const isSystem = SYSTEM_ROLE_CODES.includes(role.role_code);
  const locked = role.role_code === LOCKED_PERMISSION_ROLE && viewer?.roleCode !== LOCKED_PERMISSION_ROLE;
  return {
    ...role,
    isSystem,
    is_system: isSystem,
    permissionsLocked: locked,
    permissions_locked: locked,
  };
}
