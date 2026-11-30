import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { hasPermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';

// Không có account.read (chỉ có customer.read) thì chỉ được xem tài khoản khách hàng.
const readScope = (req) => ({ customersOnly: !hasPermission(req, PERMISSIONS.ACCOUNT_READ) });

// Điều phối các thao tác quản trị tài khoản từ HTTP sang service.
export function createAdminAccountController(service, sessionService) {
  return {
    // Nhân viên tạo tài khoản khách hàng hộ khách, trả 201.
    createCustomer: asyncHandler(async (req, res) => {
      const result = await service.createCustomerAccount(req.auth.account.user_id, req.body);
      return success(res, {
        status: 201,
        code: 'CUSTOMER_ACCOUNT_CREATED',
        message: 'Đã tạo tài khoản khách hàng.',
        data: result,
      });
    }),

    // Danh sách tài khoản (chỉ khách hàng nếu người xem không có account.read).
    list: asyncHandler(async (req, res) => {
      const result = await service.listAccounts(req.query, readScope(req));
      return success(res, {
        code: 'ACCOUNTS_RETRIEVED',
        message: 'Đã lấy danh sách tài khoản.',
        data: result,
      });
    }),

    // Danh sách vai trò (dùng cho /settings/roles).
    roles: asyncHandler(async (_req, res) => {
      const result = await service.listRoles();
      return success(res, {
        code: 'ROLES_RETRIEVED',
        message: 'Đã lấy danh sách vai trò.',
        data: result,
      });
    }),

    // Chi tiết một tài khoản kèm hồ sơ và quyền.
    detail: asyncHandler(async (req, res) => {
      const result = await service.getAccountDetail(req.params.id, readScope(req));
      return success(res, {
        code: 'ACCOUNT_DETAIL_RETRIEVED',
        message: 'Đã lấy chi tiết tài khoản.',
        data: result,
      });
    }),

    // Đổi trạng thái tài khoản (ACTIVE / INACTIVE / LOCKED).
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

    // Xóa cứng tài khoản.
    remove: asyncHandler(async (req, res) => {
      await service.deleteAccount(req.auth.account.user_id, req.params.id, sessionService);
      return success(res, {
        code: 'ACCOUNT_DELETED',
        message: 'Đã xóa tài khoản.',
      });
    }),
  };
}
