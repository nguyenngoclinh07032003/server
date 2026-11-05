import { createPermissionRepository } from './permission.repository.js';
import { loggedService } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { userIdSchema } from '../users/user-query.validator.js';

// Chỉ đọc vai trò/quyền hạn; hai danh mục này cố định, không có API ghi.
export function createRoleService({
  permissionRepository = createPermissionRepository,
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
  }, 'roleService');
}
