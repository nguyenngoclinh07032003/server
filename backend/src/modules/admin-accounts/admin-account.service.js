import { loggedService } from '../../shared/utils/logger.js';
import { internalAccountSchema } from '../auth/auth.validator.js';
import {
  userIdSchema,
  accountListSchema,
  accountStatusUpdateSchema,
} from '../users/user-query.validator.js';
import { hashPassword } from '../../shared/utils/password.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { MANAGER_MANAGEABLE_ROLES, SOFT_DELETE_STATUSES } from '../../shared/constants/roles.js';
import { createUserRepository } from '../users/user.repository.js';
import { createPermissionRepository } from '../roles/permission.repository.js';
import { toPublicAccount, toPublicProfile, toAccountListItem, toAdminAccount } from '../users/user.mapper.js';
// Điều phối tạo tài khoản nội bộ với kiểm tra quyền trực tiếp trong transaction.
export function createAdminAccountService({
  transaction = withTransaction,
  repository = createUserRepository,
  permissionRepository = createPermissionRepository,
} = {}) {
  return loggedService(
    {
      // ADMIN ACTIVE có user.create tạo được mọi role nội bộ, kể cả ADMIN mới;
      // MANAGER ACTIVE chỉ tạo được role thấp hơn (OFFICE_STAFF/TECHNICIAN).
      async createAccount(actorId, input) {
        const id = userIdSchema.safeParse(actorId);
        if (!id.success) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
        const parsed = internalAccountSchema.safeParse(input);
        if (!parsed.success)
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Dữ liệu không hợp lệ.',
            parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
          );
        const passwordHash = await hashPassword(parsed.data.password);
        try {
          const created = await transaction(async (client) => {
            const users = repository(client);
            const permissions = permissionRepository(client);
            // Khóa chia sẻ và đọc lại người thao tác trong transaction, không chỉ tin dữ liệu từ middleware.
            const actor = await users.findAccountByIdForShare(id.data);
            if (!actor || actor.account_status !== 'ACTIVE')
              throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
            const { username, email, full_name, phone, address, role } = parsed.data;
            // Cả ADMIN và MANAGER đều cần quyền user.create theo ma trận quyền trong DB.
            if (!['ADMIN', 'MANAGER'].includes(actor.role_code) || !(await permissions.hasPermission(id.data, 'user.create')))
              throw new AppError(403, 'FORBIDDEN', 'Chỉ ADMIN hoặc MANAGER có quyền tạo tài khoản nội bộ.');
            if (actor.role_code === 'MANAGER' && !MANAGER_MANAGEABLE_ROLES.includes(role))
              throw new AppError(403, 'FORBIDDEN', 'MANAGER chỉ được tạo tài khoản nhân viên văn phòng hoặc kỹ thuật viên.');
            const userId = await users.insertAccount({ username, email, passwordHash, roleCode: role });
            if (!userId) throw new AppError(503, 'ROLE_NOT_CONFIGURED', 'Vai trò chưa được cấu hình.');
            await users.insertProfile({ userId, full_name, phone: phone ?? null, address: address ?? null });
            const account = await users.findAccountById(userId);
            const profile = await users.findProfileByUserId(userId);
            return { account: toPublicAccount(account), profile: toPublicProfile(profile) };
          });
          return created;
        } catch (error) {
          if (error.name === 'SequelizeUniqueConstraintError' || error.code === '23505')
            throw new AppError(409, 'ACCOUNT_ALREADY_EXISTS', 'Username hoặc email đã được sử dụng.');
          throw error;
        }
      },
      // Lấy danh sách tài khoản có tìm kiếm, lọc theo vai trò/trạng thái và phân trang.
      async listAccounts(query = {}) {
        const parsed = accountListSchema.safeParse(query);
        if (!parsed.success)
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Dữ liệu không hợp lệ.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.') || 'query',
              message: issue.message,
            })),
          );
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
      async getAccountDetail(targetUserId) {
        const parsed = userIdSchema.safeParse(targetUserId);
        if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID tài khoản không hợp lệ.');
        const users = repository();
        const permissions = permissionRepository();
        const accountRow = await users.findAccountById(parsed.data);
        if (!accountRow) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.');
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
        if (!actorParsed.success) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
        const targetParsed = userIdSchema.safeParse(targetUserId);
        if (!targetParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID tài khoản không hợp lệ.');
        const bodyParsed = accountStatusUpdateSchema.safeParse(input);
        if (!bodyParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Trạng thái không hợp lệ.');

        const newStatus = bodyParsed.data.status;
        if (newStatus !== 'ACTIVE' && actorParsed.data === targetParsed.data)
          throw new AppError(409, 'CANNOT_LOCK_SELF', 'Không thể tự khóa hoặc vô hiệu hóa tài khoản đang đăng nhập.');

        return transaction(async (client) => {
          const users = repository(client);
          // Tuần tự hóa cập nhật trạng thái để hai yêu cầu không cùng khóa hết ADMIN.
          await users.lockAdminRole();
          const actor = await users.findAccountByIdForShare(actorParsed.data);
          if (!actor || actor.account_status !== 'ACTIVE')
            throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
          const isManager = actor.role_code === 'MANAGER';
          if (actor.role_code !== 'ADMIN' && !isManager)
            throw new AppError(403, 'FORBIDDEN', 'Chỉ ADMIN hoặc MANAGER có quyền thay đổi trạng thái tài khoản.');
          if (isManager && !SOFT_DELETE_STATUSES.includes(newStatus))
            throw new AppError(403, 'FORBIDDEN', 'MANAGER chỉ được khóa hoặc vô hiệu hóa tài khoản.');

          const target = await users.findAccountByIdForShare(targetParsed.data);
          if (!target) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.');
          if (isManager && !MANAGER_MANAGEABLE_ROLES.includes(target.role_code))
            throw new AppError(403, 'FORBIDDEN', 'MANAGER chỉ được khóa tài khoản nhân viên văn phòng, kỹ thuật viên hoặc khách hàng.');

          if (target.role_code === 'ADMIN' && target.account_status === 'ACTIVE' && newStatus !== 'ACTIVE') {
            const activeAdmins = await users.countActiveAdmins();
            if (activeAdmins <= 1) {
              throw new AppError(
                409,
                'LAST_ADMIN_PROTECTED',
                'Không thể khóa hoặc vô hiệu hóa ADMIN hoạt động cuối cùng.',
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
      },

      // Xóa cứng tài khoản cùng hồ sơ (CASCADE); dữ liệu nghiệp vụ còn tham chiếu (RESTRICT) thì trả 409.
      async deleteAccount(actorId, targetUserId, sessionService) {
        const actorParsed = userIdSchema.safeParse(actorId);
        if (!actorParsed.success) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
        const targetParsed = userIdSchema.safeParse(targetUserId);
        if (!targetParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID tài khoản không hợp lệ.');
        // Không cho tự xóa; vì người thao tác là ADMIN ACTIVE còn lại nên hệ thống luôn giữ ít nhất một ADMIN.
        if (actorParsed.data === targetParsed.data)
          throw new AppError(409, 'CANNOT_DELETE_SELF', 'Không thể tự xóa tài khoản đang đăng nhập.');

        try {
          await transaction(async (client) => {
            const users = repository(client);
            // Cùng khóa với cập nhật trạng thái để hai ADMIN không xóa/khóa lẫn nhau cùng lúc.
            await users.lockAdminRole();
            const actor = await users.findAccountByIdForShare(actorParsed.data);
            if (!actor || actor.account_status !== 'ACTIVE')
              throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
            if (actor.role_code !== 'ADMIN')
              throw new AppError(403, 'FORBIDDEN', 'Chỉ ADMIN có quyền xóa tài khoản.');
            const deleted = await users.deleteAccount(targetParsed.data);
            if (!deleted) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.');
            // Thu hồi phiên trước khi commit để Redis lỗi thì rollback, giống cập nhật trạng thái.
            await sessionService.logoutAll(targetParsed.data);
          });
        } catch (error) {
          if (error.name === 'SequelizeForeignKeyConstraintError' || error.code === '23503')
            throw new AppError(
              409,
              'ACCOUNT_IN_USE',
              'Tài khoản đang được dữ liệu khác tham chiếu, hãy khóa tài khoản thay vì xóa.',
            );
          throw error;
        }
      },
    },
    'adminAccount',
  );
}
