import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

/** Người thao tác, lấy từ phiên đã xác thực - không bao giờ từ body. */
export const actorOf = (req) => ({
  userId: req.auth.account.user_id,
  roleCode: req.auth.account.role?.role_code,
  permissions: req.auth.permissions ?? new Set(),
});

// Nhận HTTP cho /roles và /permissions rồi gọi role service; dữ liệu đầu vào do service kiểm tra.
export function createRoleController(service) {
  return {
    // Danh sách vai trò kèm quyền.
    listRoles: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLES_LIST', message: 'Đã lấy danh sách vai trò.', data: await service.listRoles(actorOf(req)) })),

    // Chi tiết một vai trò theo id.
    getRoleDetail: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_DETAIL', message: 'Đã lấy chi tiết vai trò.', data: await service.getRoleDetail(req.params.id, actorOf(req)) })),

    // Dữ liệu ma trận vai trò - quyền (GET /roles/permissions).
    listRolePermissions: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_PERMISSIONS_LIST', message: 'Đã lấy danh sách quyền của vai trò.', data: await service.listRolePermissions(req.query, actorOf(req)) })),

    // Danh mục toàn bộ quyền (GET /permissions).
    listPermissions: asyncHandler(async (_req, res) =>
      success(res, { code: 'PERMISSIONS_LIST', message: 'Đã lấy danh mục quyền.', data: await service.listPermissions() })),

    // Tạo vai trò mới, trả 201.
    createRole: asyncHandler(async (req, res) =>
      success(res, { status: 201, code: 'ROLE_CREATED', message: 'Đã tạo vai trò.', data: await service.createRole(actorOf(req), req.body) })),

    // Sửa tên/mô tả vai trò.
    updateRole: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_UPDATED', message: 'Đã cập nhật vai trò.', data: await service.updateRole(actorOf(req), req.params.id, req.body) })),

    // Thay toàn bộ quyền của vai trò.
    setPermissions: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_PERMISSIONS_UPDATED', message: 'Đã cập nhật quyền của vai trò.', data: await service.setPermissions(actorOf(req), req.params.id, req.body) })),

    // Xóa vai trò.
    deleteRole: asyncHandler(async (req, res) =>
      success(res, { code: 'ROLE_DELETED', message: 'Đã xóa vai trò.', data: await service.deleteRole(actorOf(req), req.params.id) })),
  };
}
