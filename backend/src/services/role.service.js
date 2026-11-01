import { createPermissionRepository } from '../repositories/permission.repository.js';
import { loggedService } from '../utils/logger.js';

export function createRoleService({
  permissionRepository = createPermissionRepository,
} = {}) {
  return loggedService({
    async listRoles() {
      const repo = permissionRepository();
      return repo.listRolesWithPermissions();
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

