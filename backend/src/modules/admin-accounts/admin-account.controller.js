import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { hasPermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';

// Không có account.read (chỉ có customer.read) thì chỉ được xem tài khoản khách hàng.
const readScope = (req) => ({ customersOnly: !hasPermission(req, PERMISSIONS.ACCOUNT_READ) });

// Điều phối các thao tác quản trị tài khoản từ HTTP sang service.
export function createAdminAccountController(service, sessionService) {
  return {
    create: asyncHandler(async (req, res) => {
      const result = await service.createAccount(req.auth.account.user_id, req.body);
      return success(res, {
        status: 201,
        code: 'ACCOUNT_CREATED',
        message: 'Internal account created.',
        data: result,
      });
    }),

    createCustomer: asyncHandler(async (req, res) => {
      const result = await service.createCustomerAccount(req.auth.account.user_id, req.body);
      return success(res, {
        status: 201,
        code: 'CUSTOMER_ACCOUNT_CREATED',
        message: 'Customer account created.',
        data: result,
      });
    }),

    list: asyncHandler(async (req, res) => {
      const result = await service.listAccounts(req.query, readScope(req));
      return success(res, {
        code: 'ACCOUNTS_RETRIEVED',
        message: 'Account list retrieved.',
        data: result,
      });
    }),

    roles: asyncHandler(async (_req, res) => {
      const result = await service.listRoles();
      return success(res, {
        code: 'ROLES_RETRIEVED',
        message: 'Role list retrieved.',
        data: result,
      });
    }),

    detail: asyncHandler(async (req, res) => {
      const result = await service.getAccountDetail(req.params.id, readScope(req));
      return success(res, {
        code: 'ACCOUNT_DETAIL_RETRIEVED',
        message: 'Account details retrieved.',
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
        message: 'Account status updated.',
        data: result,
      });
    }),

    remove: asyncHandler(async (req, res) => {
      await service.deleteAccount(req.auth.account.user_id, req.params.id, sessionService);
      return success(res, {
        code: 'ACCOUNT_DELETED',
        message: 'Account deleted.',
      });
    }),
  };
}
