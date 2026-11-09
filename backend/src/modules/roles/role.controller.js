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
    listRoles: asyncHandler(async (_req, res) =>
      success(res, { code: 'ROLES_LIST', message: 'Đã tải danh sách vai trò.', data: await service.listRoles() })),

    getRoleDetail: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_DETAIL', message: 'Đã tải thông tin chi tiết vai trò.', data: await service.getRoleDetail(req.params.id) })),

    listRolePermissions: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_PERMISSIONS_LIST', message: 'Đã tải danh sách quyền hạn vai trò.', data: await service.listRolePermissions(req.query) })),

    listPermissions: asyncHandler(async (_req, res) =>
      success(res, { code: 'PERMISSIONS_LIST', message: 'Đã tải danh mục quyền hạn.', data: await service.listPermissions() })),

    createRole: asyncHandler(async (req, res) =>
      success(res, { status: 201, code: 'ROLE_CREATED', message: 'Đã tạo vai trò.', data: await service.createRole(actorOf(req), req.body) })),

    updateRole: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_UPDATED', message: 'Đã cập nhật vai trò.', data: await service.updateRole(actorOf(req), req.params.id, req.body) })),

    setPermissions: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_PERMISSIONS_UPDATED', message: 'Đã cập nhật quyền của vai trò.', data: await service.setPermissions(actorOf(req), req.params.id, req.body) })),

    deleteRole: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_DELETED', message: 'Đã xóa vai trò.', data: await service.deleteRole(actorOf(req), req.params.id) })),
  };
}
