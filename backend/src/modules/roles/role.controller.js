import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

export function createRoleController(service) {
  return {
    listRoles: asyncHandler(async (_req, res) => {
      const result = await service.listRoles();
      return success(res, {
        code: 'ROLES_LIST',
        message: 'Đã tải danh sách vai trò.',
        data: result,
      });
    }),

    getRoleDetail: asyncHandler(async (req, res) => {
      const result = await service.getRoleDetail(req.params.id);
      return success(res, {
        code: 'ROLE_DETAIL',
        message: 'Đã tải thông tin chi tiết vai trò.',
        data: result,
      });
    }),

    listRolePermissions: asyncHandler(async (req, res) => {
      const result = await service.listRolePermissions(req.query);
      return success(res, {
        code: 'ROLE_PERMISSIONS_LIST',
        message: 'Đã tải danh sách quyền hạn vai trò.',
        data: result,
      });
    }),

    listPermissions: asyncHandler(async (_req, res) => {
      const result = await service.listPermissions();
      return success(res, {
        code: 'PERMISSIONS_LIST',
        message: 'Đã tải danh mục quyền hạn.',
        data: result,
      });
    }),

    updateRolePermissions: asyncHandler(async (req, res) => {
      const result = await service.updateRolePermissions(
        req.auth?.account,
        req.params.id,
        req.body,
      );
      return success(res, {
        code: 'ROLE_PERMISSIONS_UPDATED',
        message: 'Cập nhật quyền hạn vai trò thành công.',
        data: result,
      });
    }),
  };
}
