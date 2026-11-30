import { logger } from '../../shared/utils/logger.js';
import { customerAccountSchema } from '../auth/auth.validator.js';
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
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { accountNotices } from '../notifications/account-notices.js';
import { isForeignKeyViolation, onUniqueViolation } from '../../shared/utils/db-errors.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { pageMeta } from '../../shared/utils/response.js';

const log = logger.child('AdminAccountService');
// Quản trị tài khoản (/admin/accounts): tạo tài khoản khách hàng, xem danh sách/chi tiết, đổi trạng thái, xóa.
// Các thao tác ghi đọc lại người thao tác và kiểm tra quyền trực tiếp trong transaction.
export function createAdminAccountService({
  transaction = withTransaction,
  repository = createUserRepository,
  permissionRepository = createPermissionRepository,
  accountScope = createAccountScope(),
  notifier = defaultNotifier,
} = {}) {
  return {
      // POST /admin/accounts/customers — nhân viên (customer.create) tạo tài khoản KHÁCH HÀNG hộ khách.
      // Email coi như đã xác thực (nhân viên tạo, khách đặt đơn được ngay). Hồ sơ khách nối với khách tổng đài
      // cùng SĐT (chưa có tài khoản) nếu có, không thì tạo mới. Không có trường nhân sự.
      async createCustomerAccount(actorId, input) {
        const id = userIdSchema.safeParse(actorId);
        if (!id.success) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
        const { username, email, password, full_name, phone, address = null } = parseOrThrow(customerAccountSchema, input, 'Dữ liệu không hợp lệ.', '');
        const passwordHash = await hashPassword(password);
        const created = await onUniqueViolation(() => transaction(async (client) => {
          const users = repository(client);
          const actor = await users.findAccountByIdForShare(id.data);
          if (!actor || actor.account_status !== 'ACTIVE')
            throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
          assertPermission(await accountScope.actorOf(actor), PERMISSIONS.CUSTOMER_CREATE);
          const phones = phoneVariants(phone);
          const userId = await users.insertAccount({ username, email, passwordHash, roleCode: 'CUSTOMER' });
          if (!userId) throw new AppError(503, 'ROLE_NOT_CONFIGURED', 'Vai trò khách hàng chưa được cấu hình.');
          await users.insertProfile({ userId, full_name, phone: phones[0], address });
          await users.markEmailVerified(userId);
          const customer = await users.linkOrCreateCustomer({ userId, name: full_name, phones, email });
          return {
            account: toPublicAccount(await users.findAccountById(userId)),
            profile: toPublicProfile(await users.findProfileByUserId(userId)),
            customer: { customer_id: Number(customer.customer_id), linked_existing: customer.linked },
          };
        }), () => new AppError(409, 'ACCOUNT_ALREADY_EXISTS', 'Tên đăng nhập hoặc email đã được sử dụng.'));
        log.auth('ACCOUNT_CREATED', created.account?.user_id ?? '-', `CUSTOMER by ${id.data}`,
          { meta: { actor: id.data, role: 'CUSTOMER', customerId: created.customer.customer_id, linkedExisting: created.customer.linked_existing } });
        return created;
      },
      // Lấy danh sách tài khoản có tìm kiếm, lọc theo vai trò/trạng thái và phân trang.
      // customersOnly (chỉ có customer.read): luôn lọc role CUSTOMER; xin role khác -> 403.
      async listAccounts(query = {}, { customersOnly = false } = {}) {
        const filters = parseOrThrow(accountListSchema, query, 'Dữ liệu không hợp lệ.', 'query');
        if (customersOnly) {
          if (filters.role && filters.role !== 'CUSTOMER')
            throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền truy cập chức năng này.');
          filters.role = 'CUSTOMER';
        }
        const users = repository();
        const result = await users.listAccounts(filters);
        return {
          items: result.items.map(toAccountListItem),
          pagination: pageMeta(filters, result.total),
        };
      },

      // Lấy chi tiết một tài khoản kèm hồ sơ và danh sách quyền.
      // Lưu ý: tài khoản không ACTIVE thì permissions là [] (repository chỉ đọc quyền của tài khoản ACTIVE).
      // customersOnly: tài khoản không phải CUSTOMER trả 404 như không tồn tại (không lộ nhân viên/ADMIN).
      async getAccountDetail(targetUserId, { customersOnly = false } = {}) {
        const parsed = userIdSchema.safeParse(targetUserId);
        if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID tài khoản không hợp lệ.');
        const users = repository();
        const permissions = permissionRepository();
        const accountRow = await users.findAccountById(parsed.data);
        if (!accountRow || (customersOnly && accountRow.role_code !== 'CUSTOMER'))
          throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.');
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

      // Lấy danh sách vai trò (5 role gốc + role tự tạo), không kèm quyền.
      async listRoles() {
        const permissions = permissionRepository();
        const result = await permissions.listRoles();
        return { roles: result };
      },

      // Cập nhật trạng thái tài khoản (ACTIVE / INACTIVE / LOCKED), bảo vệ ADMIN cuối cùng và thu hồi phiên Redis.
      // Khóa/ngừng cần user.update, mở lại (ACTIVE) cần thêm user.manage; chỉ áp lên tài khoản có role nằm dưới
      // người thao tác (roles/account-scope.js, ADMIN không giới hạn). Không tự khóa chính mình.
      async updateAccountStatus(actorId, targetUserId, input, sessionService) {
        const actorParsed = userIdSchema.safeParse(actorId);
        if (!actorParsed.success) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
        const targetParsed = userIdSchema.safeParse(targetUserId);
        if (!targetParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID tài khoản không hợp lệ.');
        const bodyParsed = accountStatusUpdateSchema.safeParse(input);
        if (!bodyParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Trạng thái không hợp lệ.');

        const newStatus = bodyParsed.data.status;
        if (newStatus !== 'ACTIVE' && actorParsed.data === targetParsed.data)
          throw new AppError(409, 'CANNOT_LOCK_SELF', 'Bạn không thể khóa hoặc ngừng hoạt động tài khoản của chính mình.');

        const result = await transaction(async (client) => {
          const users = repository(client);
          // Tuần tự hóa cập nhật trạng thái để hai yêu cầu không cùng khóa hết ADMIN.
          await users.lockAdminRole();
          const actor = await users.findAccountByIdForShare(actorParsed.data);
          if (!actor || actor.account_status !== 'ACTIVE')
            throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
          // user.update: khóa / vô hiệu hóa. Mở khóa (ACTIVE) cần thêm user.manage.
          const scope = await accountScope.actorOf(actor);
          assertPermission(scope, PERMISSIONS.USER_UPDATE);
          if (newStatus === 'ACTIVE') assertPermission(scope, PERMISSIONS.USER_MANAGE);

          const target = await users.findAccountByIdForShare(targetParsed.data);
          if (!target) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.');
          await accountScope.assertCanManage(scope, [target.role_code],
            'Bạn chỉ có thể đổi trạng thái tài khoản có vai trò thấp hơn vai trò của mình.');

          // Bảo vệ ADMIN cuối (AIAS Level 1, không tự sửa): không khóa/ngừng ADMIN ACTIVE cuối cùng.
          if (target.role_code === 'ADMIN' && target.account_status === 'ACTIVE' && newStatus !== 'ACTIVE') {
            const activeAdmins = await users.countActiveAdmins();
            if (activeAdmins <= 1) {
              throw new AppError(
                409,
                'LAST_ADMIN_PROTECTED',
                'Không thể khóa hoặc ngừng hoạt động tài khoản ADMIN đang hoạt động cuối cùng.',
              );
            }
          }

          const row = await users.updateAccountStatus(targetParsed.data, newStatus);
          const profile = await users.findProfileByUserId(targetParsed.data);
          // Thu hồi phiên trước khi commit: Redis lỗi thì rollback, không để DB đã khóa mà API báo lỗi.
          if (newStatus !== 'ACTIVE') await sessionService.logoutAll(targetParsed.data);
          // Mở lại tài khoản đang khóa / ngừng: báo người đó (thấy khi đăng nhập lại). Khóa thì không báo (bị đăng xuất ngay).
          if (newStatus === 'ACTIVE' && target.account_status !== 'ACTIVE')
            await notifier(client).users([targetParsed.data], accountNotices.unlocked());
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
        if (!actorParsed.success) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
        const targetParsed = userIdSchema.safeParse(targetUserId);
        if (!targetParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID tài khoản không hợp lệ.');
        // Không cho tự xóa. Chỉ ADMIN mới xóa được ADMIN (account-scope), và người xóa là một ADMIN ACTIVE khác
        // còn ở lại, nên hệ thống luôn giữ ít nhất một ADMIN.
        if (actorParsed.data === targetParsed.data)
          throw new AppError(409, 'CANNOT_DELETE_SELF', 'Bạn không thể xóa tài khoản của chính mình.');

        try {
          await transaction(async (client) => {
            const users = repository(client);
            // Cùng khóa với cập nhật trạng thái để hai ADMIN không xóa/khóa lẫn nhau cùng lúc.
            await users.lockAdminRole();
            const actor = await users.findAccountByIdForShare(actorParsed.data);
            if (!actor || actor.account_status !== 'ACTIVE')
              throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
            const scope = await accountScope.actorOf(actor);
            assertPermission(scope, PERMISSIONS.ACCOUNT_DELETE);
            // Người không phải ADMIN chỉ xóa được tài khoản thuộc role thấp hơn mình (không bao giờ xóa ADMIN).
            const target = await users.findAccountByIdForShare(targetParsed.data);
            if (!target) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.');
            await accountScope.assertCanManage(scope, [target.role_code],
              'Bạn chỉ có thể xóa tài khoản có vai trò thấp hơn vai trò của mình.');
            const deleted = await users.deleteAccount(targetParsed.data);
            if (!deleted) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.');
            // Thu hồi phiên trước khi commit để Redis lỗi thì rollback, giống cập nhật trạng thái.
            await sessionService.logoutAll(targetParsed.data);
          });
        } catch (error) {
          if (isForeignKeyViolation(error))
            throw new AppError(
              409,
              'ACCOUNT_IN_USE',
              'Tài khoản đang được dữ liệu khác tham chiếu. Hãy khóa tài khoản thay vì xóa.',
            );
          throw error;
        }
        log.auth('ACCOUNT_DELETED', targetParsed.data, `by ${actorParsed.data}`, { meta: { actor: actorParsed.data } });
      },
    };
}
