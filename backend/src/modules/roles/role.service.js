import { createPermissionRepository } from './permission.repository.js';
import { loggedService } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { userIdSchema } from '../users/user-query.validator.js';
import { withTransaction } from '../../db/transaction.js';

export function createRoleService({
  permissionRepository = createPermissionRepository,
  transaction = withTransaction,
} = {}) {
  return loggedService({
    async listRoles() {
      const repo = permissionRepository();
      return repo.listRolesWithPermissions();
    },

    async getRoleDetail(id) {
      const parsed = userIdSchema.safeParse(id);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID vai trò không hợp lệ.');
      const repo = permissionRepository();
      const role = await repo.findRoleById(parsed.data);
      if (!role) {
        throw new AppError(404, 'ROLE_NOT_FOUND', 'Không tìm thấy vai trò.');
      }
      return role;
    },

    async listPermissions() {
      const repo = permissionRepository();
      return repo.listAllPermissions();
    },

    async listRolePermissions(query = {}) {
      const repo = permissionRepository();
      if (query.grouped === 'true' || query.by_role === 'true') {
        return repo.listRolesWithPermissions();
      }
      return repo.listAllPermissions();
    },

    async updateRolePermissions(actor, id, input) {
      const parsed = userIdSchema.safeParse(String(id));
      if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID vai trò không hợp lệ.');

      const permissionIds = Array.isArray(input?.permissionIds)
        ? input.permissionIds
        : Array.isArray(input?.permission_ids)
        ? input.permission_ids
        : null;

      if (!permissionIds) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Danh sách quyền hạn (permissionIds) không hợp lệ.');
      }

      const cleanedIds = permissionIds
        .map((pId) => Number(pId))
        .filter((pId) => Number.isInteger(pId) && pId > 0);

      return transaction(async (client) => {
        const repo = permissionRepository(client);
        const role = await repo.findRoleById(parsed.data);
        if (!role) {
          throw new AppError(404, 'ROLE_NOT_FOUND', 'Không tìm thấy vai trò.');
        }

        // Bảo vệ self-lockout: Nếu là role ADMIN, không được phép gỡ bỏ quyền quản trị vai trò
        if (role.code === 'ADMIN') {
          const allPerms = await repo.listAllPermissions();
          const managePerm = allPerms.find((p) => p.code === 'role.permission.manage');
          if (managePerm && !cleanedIds.includes(Number(managePerm.id))) {
            throw new AppError(422, 'ROLE_SELF_LOCKOUT', 'Không thể gỡ bỏ quyền quản trị vai trò khỏi tài khoản ADMIN.');
          }
        }

        const updated = await repo.updateRolePermissions(parsed.data, cleanedIds);
        return updated;
      });
    },
  }, 'roleService');
}
