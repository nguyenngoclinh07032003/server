import { createPermissionRepository } from '../repositories/permission.repository.js';
import { loggedService } from '../utils/logger.js';
import { AppError } from '../utils/app-error.js';

export function createRoleService({
  permissionRepository = createPermissionRepository,
} = {}) {
  return loggedService({
    async listRoles() {
      const repo = permissionRepository();
      return repo.listRolesWithPermissions();
    },

    async getRoleDetail(id) {
      const repo = permissionRepository();
      const role = await repo.findRoleById(id);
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
