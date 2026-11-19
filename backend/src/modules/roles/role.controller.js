import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

/** Người thao tác, lấy từ phiên đã xác thực - không bao giờ từ body. */
export const actorOf = (req) => ({
  userId: req.auth.account.user_id,
  roleCode: req.auth.account.role?.role_code,
  permissions: req.auth.permissions ?? new Set(),
});

export function createRoleController(service) {
  return {
    listRoles: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLES_LIST', message: 'Role list retrieved.', data: await service.listRoles(actorOf(req)) })),

    getRoleDetail: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_DETAIL', message: 'Role details retrieved.', data: await service.getRoleDetail(req.params.id, actorOf(req)) })),

    listRolePermissions: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_PERMISSIONS_LIST', message: 'Role permission list retrieved.', data: await service.listRolePermissions(req.query, actorOf(req)) })),

    listPermissions: asyncHandler(async (_req, res) =>
      success(res, { code: 'PERMISSIONS_LIST', message: 'Permission catalog retrieved.', data: await service.listPermissions() })),

    createRole: asyncHandler(async (req, res) =>
      success(res, { status: 201, code: 'ROLE_CREATED', message: 'Role created.', data: await service.createRole(actorOf(req), req.body) })),

    updateRole: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_UPDATED', message: 'Role updated.', data: await service.updateRole(actorOf(req), req.params.id, req.body) })),

    setPermissions: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_PERMISSIONS_UPDATED', message: 'Role permissions updated.', data: await service.setPermissions(actorOf(req), req.params.id, req.body) })),

    deleteRole: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_DELETED', message: 'Role deleted.', data: await service.deleteRole(actorOf(req), req.params.id) })),
  };
}
