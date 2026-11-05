import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Điều phối các thao tác quản trị tài khoản từ HTTP sang service.
export function createAdminAccountController(service, sessionService) {
  return {
    create: asyncHandler(async (req, res) => {
      const result = await service.createAccount(req.auth.account.user_id, req.body);
      return success(res, {
        status: 201,
        code: 'ACCOUNT_CREATED',
        message: 'Đã tạo tài khoản nội bộ.',
        data: result,
      });
    }),

    list: asyncHandler(async (req, res) => {
      const result = await service.listAccounts(req.query);
      return success(res, {
        code: 'ACCOUNTS_RETRIEVED',
        message: 'Đã tải danh sách tài khoản.',
        data: result,
      });
    }),

    roles: asyncHandler(async (_req, res) => {
      const result = await service.listRoles();
      return success(res, {
        code: 'ROLES_RETRIEVED',
        message: 'Đã tải danh sách vai trò.',
        data: result,
      });
    }),

    detail: asyncHandler(async (req, res) => {
      const result = await service.getAccountDetail(req.params.id);
      return success(res, {
        code: 'ACCOUNT_DETAIL_RETRIEVED',
        message: 'Đã tải thông tin chi tiết tài khoản.',
        data: result,
      });
    }),

    updateStatus: asyncHandler(async (req, res) => {
      const result = await service.updateAccountStatus(
        req.auth.account.user_id,
        req.params.id,
        req.body,
        sessionService,
      );
      return success(res, {
        code: 'ACCOUNT_STATUS_UPDATED',
        message: 'Đã cập nhật trạng thái tài khoản.',
        data: result,
      });
    }),

    remove: asyncHandler(async (req, res) => {
      await service.deleteAccount(req.auth.account.user_id, req.params.id, sessionService);
      return success(res, {
        code: 'ACCOUNT_DELETED',
        message: 'Đã xóa tài khoản.',
      });
    }),
  };
}
