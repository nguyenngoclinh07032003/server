import { asyncHandler } from '../utils/async-handler.js';
import { success } from '../utils/response.js';

export function createRoleController(service) {
  return {
    listRoles: asyncHandler(async (_req, res) =>
      success(res, {
        code: 'ROLES_LIST',
        message: 'Đã tải danh sách vai trò.',
        data: await service.listRoles(),
      }),
    ),

    getRoleDetail: asyncHandler(async (req, res) =>
      success(res, {
        code: 'ROLE_DETAIL',
        message: 'Đã tải thông tin chi tiết vai trò.',
        data: await service.getRoleDetail(req.params.id),
      }),
    ),

    listRolePermissions: asyncHandler(async (req, res) =>
      success(res, {
        code: 'ROLE_PERMISSIONS_LIST',
        message: 'Đã tải danh sách quyền hạn vai trò.',
        data: await service.listRolePermissions(req.query),
      }),
    ),

    listPermissions: asyncHandler(async (_req, res) =>
      success(res, {
        code: 'PERMISSIONS_LIST',
        message: 'Đã tải danh mục quyền hạn.',
        data: await service.listPermissions(),
      }),
    ),
  };
}
