import { logger } from '../../shared/utils/logger.js';
import { internalAccountSchema, customerAccountSchema } from '../auth/auth.validator.js';
import { phoneVariants } from '../../shared/utils/phone.js';
import {
  userIdSchema,
  accountListSchema,
  accountStatusUpdateSchema,
} from '../users/user-query.validator.js';
import { hashPassword } from '../../shared/utils/password.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createAccountScope, assertPermission } from '../roles/account-scope.js';
import { createUserRepository } from '../users/user.repository.js';
import { createPermissionRepository } from '../roles/permission.repository.js';
import { toPublicAccount, toPublicProfile, toAccountListItem, toAdminAccount } from '../users/user.mapper.js';

const log = logger.child('AdminAccountService');
// Điều phối tạo tài khoản nội bộ với kiểm tra quyền trực tiếp trong transaction.
export function createAdminAccountService({
  transaction = withTransaction,
  repository = createUserRepository,
  permissionRepository = createPermissionRepository,
  accountScope = createAccountScope(),
} = {}) {
  return {
      // ADMIN ACTIVE có user.create tạo được mọi role nội bộ, kể cả ADMIN mới;
      // MANAGER ACTIVE chỉ tạo được role thấp hơn (OFFICE_STAFF/TECHNICIAN).
      async createAccount(actorId, input) {
        const id = userIdSchema.safeParse(actorId);
        if (!id.success) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
        const parsed = internalAccountSchema.safeParse(input);
        if (!parsed.success)
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid data.',
            parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
          );
        const passwordHash = await hashPassword(parsed.data.password);
        try {
          const created = await transaction(async (client) => {
            const users = repository(client);
            // Khóa chia sẻ và đọc lại người thao tác trong transaction, không chỉ tin dữ liệu từ middleware.
            const actor = await users.findAccountByIdForShare(id.data);
            if (!actor || actor.account_status !== 'ACTIVE')
              throw new AppError(401, 'UNAUTHENTICATED', 'Account is not available.');
            const { username, email, full_name, phone, address, role } = parsed.data;
            // Kiểm tra lại quyền user.create theo ma trận hiện tại (không chỉ ở route), rồi phạm vi:
            // chỉ tạo được tài khoản thuộc role thấp hơn mình (ADMIN không giới hạn).
            const scope = await accountScope.actorOf(actor);
            assertPermission(scope, PERMISSIONS.USER_CREATE);
            await accountScope.assertCanManage(scope, [role], 'You can only create accounts with roles lower than your own.');
            const userId = await users.insertAccount({ username, email, passwordHash, roleCode: role, internalOnly: true });
            if (!userId) throw new AppError(400, 'ROLE_NOT_FOUND', 'The role does not exist or is not an internal role.');
            await users.insertProfile({ userId, full_name, phone: phone ?? null, address: address ?? null });
            const account = await users.findAccountById(userId);
            const profile = await users.findProfileByUserId(userId);
            return { account: toPublicAccount(account), profile: toPublicProfile(profile) };
          });
          log.auth('ACCOUNT_CREATED', created.account?.user_id ?? '-', `${parsed.data.role} by ${id.data}`,
            { meta: { actor: id.data, role: parsed.data.role } });
          return created;
        } catch (error) {
          if (error.name === 'SequelizeUniqueConstraintError' || error.code === '23505')
            throw new AppError(409, 'ACCOUNT_ALREADY_EXISTS', 'Username or email is already in use.');
          throw error;
        }
      },
      // POST /admin/accounts/customers — nhân viên (customer.create) tạo tài khoản KHÁCH HÀNG hộ khách.
      // Email coi như đã xác thực (nhân viên tạo, khách đặt đơn được ngay). Hồ sơ khách nối với khách tổng đài
      // cùng SĐT (chưa có tài khoản) nếu có, không thì tạo mới. Không có trường nhân sự.
      async createCustomerAccount(actorId, input) {
        const id = userIdSchema.safeParse(actorId);
        if (!id.success) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
        const parsed = customerAccountSchema.safeParse(input);
        if (!parsed.success)
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid data.',
            parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })));
        const { username, email, password, full_name, phone, address = null } = parsed.data;
        const passwordHash = await hashPassword(password);
        try {
          const created = await transaction(async (client) => {
            const users = repository(client);
            const actor = await users.findAccountByIdForShare(id.data);
            if (!actor || actor.account_status !== 'ACTIVE')
              throw new AppError(401, 'UNAUTHENTICATED', 'Account is not available.');
            assertPermission(await accountScope.actorOf(actor), PERMISSIONS.CUSTOMER_CREATE);
            const phones = phoneVariants(phone);
            const userId = await users.insertAccount({ username, email, passwordHash, roleCode: 'CUSTOMER' });
            if (!userId) throw new AppError(503, 'ROLE_NOT_CONFIGURED', 'The customer role is not configured.');
            await users.insertProfile({ userId, full_name, phone: phones[0], address });
            await users.markEmailVerified(userId);
            const customer = await users.linkOrCreateCustomer({ userId, name: full_name, phones, email });
            return {
              account: toPublicAccount(await users.findAccountById(userId)),
              profile: toPublicProfile(await users.findProfileByUserId(userId)),
              customer: { customer_id: Number(customer.customer_id), linked_existing: customer.linked },
            };
          });
          log.auth('ACCOUNT_CREATED', created.account?.user_id ?? '-', `CUSTOMER by ${id.data}`,
            { meta: { actor: id.data, role: 'CUSTOMER', customerId: created.customer.customer_id, linkedExisting: created.customer.linked_existing } });
          return created;
        } catch (error) {
          if (error.name === 'SequelizeUniqueConstraintError' || error.code === '23505')
            throw new AppError(409, 'ACCOUNT_ALREADY_EXISTS', 'Username or email is already in use.');
          throw error;
        }
      },
      // Lấy danh sách tài khoản có tìm kiếm, lọc theo vai trò/trạng thái và phân trang.
      // customersOnly (chỉ có customer.read): luôn lọc role CUSTOMER; xin role khác -> 403.
      async listAccounts(query = {}, { customersOnly = false } = {}) {
        const parsed = accountListSchema.safeParse(query);
        if (!parsed.success)
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid data.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.') || 'query',
              message: issue.message,
            })),
          );
        if (customersOnly) {
          if (parsed.data.role && parsed.data.role !== 'CUSTOMER')
            throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this feature.');
          parsed.data.role = 'CUSTOMER';
        }
        const users = repository();
        const result = await users.listAccounts(parsed.data);
        return {
          items: result.items.map(toAccountListItem),
          pagination: {
            page: parsed.data.page,
            limit: parsed.data.limit,
            total: Number(result.total),
            totalPages: Math.ceil(Number(result.total) / parsed.data.limit),
          },
        };
      },

      // Lấy chi tiết một tài khoản kèm hồ sơ và danh sách quyền.
      // customersOnly: tài khoản không phải CUSTOMER trả 404 như không tồn tại (không lộ nhân viên/ADMIN).
      async getAccountDetail(targetUserId, { customersOnly = false } = {}) {
        const parsed = userIdSchema.safeParse(targetUserId);
        if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid account ID.');
        const users = repository();
        const permissions = permissionRepository();
        const accountRow = await users.findAccountById(parsed.data);
        if (!accountRow || (customersOnly && accountRow.role_code !== 'CUSTOMER'))
          throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
        const [profileRow, permissionRows] = await Promise.all([
          users.findProfileByUserId(parsed.data),
          permissions.findPermissionsByUserId(parsed.data),
        ]);
        return {
          account: toAdminAccount(accountRow),
          profile: toPublicProfile(profileRow),
          permissions: permissionRows,
        };
      },

      // Lấy danh sách 5 vai trò cố định trong hệ thống.
      async listRoles() {
        const permissions = permissionRepository();
        const result = await permissions.listRoles();
        return { roles: result };
      },

      // Cập nhật trạng thái tài khoản (ACTIVE / INACTIVE / LOCKED), bảo vệ ADMIN cuối cùng và thu hồi phiên Redis.
      // ADMIN đặt mọi trạng thái; MANAGER chỉ xóa mềm (LOCKED/INACTIVE) tài khoản OFFICE_STAFF/TECHNICIAN/CUSTOMER.
      async updateAccountStatus(actorId, targetUserId, input, sessionService) {
        const actorParsed = userIdSchema.safeParse(actorId);
        if (!actorParsed.success) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
        const targetParsed = userIdSchema.safeParse(targetUserId);
        if (!targetParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid account ID.');
        const bodyParsed = accountStatusUpdateSchema.safeParse(input);
        if (!bodyParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid status.');

        const newStatus = bodyParsed.data.status;
        if (newStatus !== 'ACTIVE' && actorParsed.data === targetParsed.data)
          throw new AppError(409, 'CANNOT_LOCK_SELF', 'You cannot lock or deactivate your own account.');

        const result = await transaction(async (client) => {
          const users = repository(client);
          // Tuần tự hóa cập nhật trạng thái để hai yêu cầu không cùng khóa hết ADMIN.
          await users.lockAdminRole();
          const actor = await users.findAccountByIdForShare(actorParsed.data);
          if (!actor || actor.account_status !== 'ACTIVE')
            throw new AppError(401, 'UNAUTHENTICATED', 'Account is not available.');
          // user.update: khóa / vô hiệu hóa. Mở khóa (ACTIVE) cần thêm user.manage.
          const scope = await accountScope.actorOf(actor);
          assertPermission(scope, PERMISSIONS.USER_UPDATE);
          if (newStatus === 'ACTIVE') assertPermission(scope, PERMISSIONS.USER_MANAGE);

          const target = await users.findAccountByIdForShare(targetParsed.data);
          if (!target) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
          await accountScope.assertCanManage(scope, [target.role_code],
            'You can only change the status of accounts with roles lower than your own.');

          if (target.role_code === 'ADMIN' && target.account_status === 'ACTIVE' && newStatus !== 'ACTIVE') {
            const activeAdmins = await users.countActiveAdmins();
            if (activeAdmins <= 1) {
              throw new AppError(
                409,
                'LAST_ADMIN_PROTECTED',
                'The last active ADMIN cannot be locked or deactivated.',
              );
            }
          }

          const row = await users.updateAccountStatus(targetParsed.data, newStatus);
          const profile = await users.findProfileByUserId(targetParsed.data);
          // Thu hồi phiên trước khi commit: Redis lỗi thì rollback, không để DB đã khóa mà API báo lỗi.
          if (newStatus !== 'ACTIVE') await sessionService.logoutAll(targetParsed.data);
          return {
            account: toPublicAccount(row),
            profile: toPublicProfile(profile),
          };
        });
        log.auth('ACCOUNT_STATUS_CHANGED', targetParsed.data, `${newStatus} by ${actorParsed.data}`, { meta: { actor: actorParsed.data, status: newStatus } });
        return result;
      },

      // Xóa cứng tài khoản cùng hồ sơ (CASCADE); dữ liệu nghiệp vụ còn tham chiếu (RESTRICT) thì trả 409.
      async deleteAccount(actorId, targetUserId, sessionService) {
        const actorParsed = userIdSchema.safeParse(actorId);
        if (!actorParsed.success) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
        const targetParsed = userIdSchema.safeParse(targetUserId);
        if (!targetParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid account ID.');
        // Không cho tự xóa; vì người thao tác là ADMIN ACTIVE còn lại nên hệ thống luôn giữ ít nhất một ADMIN.
        if (actorParsed.data === targetParsed.data)
          throw new AppError(409, 'CANNOT_DELETE_SELF', 'You cannot delete your own account.');

        try {
          await transaction(async (client) => {
            const users = repository(client);
            // Cùng khóa với cập nhật trạng thái để hai ADMIN không xóa/khóa lẫn nhau cùng lúc.
            await users.lockAdminRole();
            const actor = await users.findAccountByIdForShare(actorParsed.data);
            if (!actor || actor.account_status !== 'ACTIVE')
              throw new AppError(401, 'UNAUTHENTICATED', 'Account is not available.');
            const scope = await accountScope.actorOf(actor);
            assertPermission(scope, PERMISSIONS.ACCOUNT_DELETE);
            // Người không phải ADMIN chỉ xóa được tài khoản thuộc role thấp hơn mình (không bao giờ xóa ADMIN).
            const target = await users.findAccountByIdForShare(targetParsed.data);
            if (!target) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
            await accountScope.assertCanManage(scope, [target.role_code],
              'You can only delete accounts with roles lower than your own.');
            const deleted = await users.deleteAccount(targetParsed.data);
            if (!deleted) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
            // Thu hồi phiên trước khi commit để Redis lỗi thì rollback, giống cập nhật trạng thái.
            await sessionService.logoutAll(targetParsed.data);
          });
        } catch (error) {
          if (error.name === 'SequelizeForeignKeyConstraintError' || error.code === '23503')
            throw new AppError(
              409,
              'ACCOUNT_IN_USE',
              'The account is referenced by other data. Lock the account instead of deleting it.',
            );
          throw error;
        }
        log.auth('ACCOUNT_DELETED', targetParsed.data, `by ${actorParsed.data}`, { meta: { actor: actorParsed.data } });
      },
    };
}
