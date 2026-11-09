import { z } from 'zod';
import { getModels } from '../../db/sequelize.models.js';
import { sequelize } from '../../config/sequelize.js';
import { hashPassword } from '../../shared/utils/password.js';
import { AppError } from '../../shared/utils/app-error.js';
import { formatUser, formatUserListItem, formatRole, formatPosition } from './users.mapper.js';
import { createUsersRepository } from './users.repository.js';
import { userIdSchema } from './user-query.validator.js';
import { storageReferenceSchema } from '../auth/auth.validator.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createAccountScope, assertPermission } from '../roles/account-scope.js';

const id = z.union([userIdSchema, z.number().int().positive().safe()]).transform(String);
const optionalText = max => z.string().trim().max(max).nullable().optional();
const ownProfileSchema = z.object({ profile: z.object({
  phone: optionalText(30), avatarUrl: storageReferenceSchema.nullable().optional(), address: optionalText(500),
  dateOfBirth: z.string().date().nullable().optional(),
}).strict().refine(value => Object.keys(value).length > 0) }).strict();
const createSchema = z.object({
  username: z.string().trim().toLowerCase().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(64), fullName: optionalText(200), employeeCode: optionalText(50),
  department: optionalText(100), positionId: id.nullable().optional(),
  hireDate: z.string().date().nullable().optional(),
  employmentStatus: z.enum(['active', 'terminated', 'on_leave']).optional(),
  roleIds: z.array(id).max(1).optional(),
  profile: z.object({ phone: optionalText(30), address: optionalText(500),
    idCardNumber: optionalText(30), dateOfBirth: z.string().date().nullable().optional(),
    bankAccount: optionalText(50), bankName: optionalText(100) }).strict().optional(),
}).strict();
// FE gửi chuỗi rỗng khi xóa trường ngày/chức vụ; coi như null. Bỏ qua trường lạ để FE gửi cả object vẫn dùng được.
const blankToNull = schema => z.preprocess(value => value === '' ? null : value, schema);
const optionalDate = blankToNull(z.string().date().nullable().optional());
const updateSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  fullName: optionalText(200), employeeCode: optionalText(50), department: optionalText(100),
  positionId: blankToNull(id.nullable().optional()), hireDate: optionalDate,
  profile: z.object({ phone: optionalText(30), address: optionalText(500), idCardNumber: optionalText(30),
    dateOfBirth: optionalDate, bankAccount: optionalText(50), bankName: optionalText(100) }).optional(),
});
// NUMERIC(14,2) >= 0; nhận số hoặc chuỗi số như trước.
const salary = blankToNull(z.union([z.number(), z.string().trim().regex(/^\d+(\.\d{1,2})?$/).transform(Number)])
  .pipe(z.number().min(0).max(999999999999.99)).nullable().optional());
const positionSchema = z.object({ name: z.string().trim().min(1).max(150),
  description: optionalText(5000), defaultSalary: salary });
const listQuerySchema = z.object({ page: z.string().optional(), limit: z.string().optional(),
  isActive: z.string().optional(), roleId: z.union([z.literal('all'), userIdSchema]).optional(),
  employmentStatus: z.enum(['all', 'active', 'terminated', 'on_leave']).or(z.literal('')).optional(),
  search: z.string().max(254).optional(), sortBy: z.string().optional(), order: z.string().optional(),
  // staff = tài khoản nội bộ (trang Quản lý nhân viên), customer = khách hàng; bỏ trống/all = tất cả như cũ.
  type: z.enum(['all', 'staff', 'customer']).optional() });
const statusSchema = z.object({ isActive: z.boolean().optional(),
  employmentStatus: z.enum(['active', 'terminated', 'on_leave']).optional(),
}).strict().refine(value => Object.keys(value).length > 0);
function parse(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) throw new AppError(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ.',
    result.error.issues.map(issue => ({ field: issue.path.join('.'), message: issue.message })));
  return result.data;
}

// Nghiệp vụ quản trị nhân sự; mọi truy vấn đi qua repository, transaction và khóa ADMIN giữ tại service.
export function createUsersService({ models = getModels(), database = sequelize, sessionService,
  repository = createUsersRepository({ models }), accountScope = createAccountScope() } = {}) {
  async function read(userId, transaction) {
    const user = await repository.findUserById(userId, transaction);
    if (!user) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy người dùng.');
    return formatUser(user);
  }
  // Dùng cùng khóa role ADMIN với admin-account service để bảo vệ giữa cả hai nhóm API.
  // Kiểm tra lại QUYỀN trong transaction (không chỉ ở route): đọc lại người thao tác và quyền theo
  // role hiện tại của họ. work nhận actor = { account, roleCode, permissions } để kiểm tra phạm vi.
  async function adminTransaction(actorId, permission, work) {
    return database.transaction(async transaction => {
      await repository.lockAdminRole(transaction);
      const account = await repository.findAccountForShare(parse(id, actorId), transaction);
      if (!account || account.account_status !== 'ACTIVE') throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
      const actor = { ...(await accountScope.actorOf(account)), account };
      assertPermission(actor, permission);
      return work(transaction, actor);
    });
  }
  async function target(userId, transaction) {
    const user = await repository.findAccountForUpdate(parse(id, userId), transaction);
    if (!user) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy người dùng.');
    return user;
  }
  async function findPosition(positionId, transaction) {
    const position = await repository.findPositionById(parse(id, positionId), transaction);
    if (!position) throw new AppError(404, 'POSITION_NOT_FOUND', 'Không tìm thấy chức vụ.');
    return position;
  }
  // Chỉ thao tác trên tài khoản / role nằm dưới mình (xem roles/account-scope.js); ADMIN không bị giới hạn.
  const ensureScope = (actor, roleCodes, message) => accountScope.assertCanManage(actor, roleCodes, message);
  // Không cho tự khóa/vô hiệu hóa chính mình (đồng nhất với /admin/accounts).
  function preventSelfLock(actor, user) {
    if (String(actor.account.user_id) === String(user.user_id))
      throw new AppError(409, 'CANNOT_LOCK_SELF', 'Không thể tự khóa hoặc vô hiệu hóa tài khoản đang đăng nhập.');
  }
  async function protectLastAdmin(user, removingAdmin, transaction) {
    if (!removingAdmin || user.role?.role_code !== 'ADMIN' || user.account_status !== 'ACTIVE') return;
    const count = await repository.countActiveAdmins(transaction);
    if (count <= 1) throw new AppError(409, 'LAST_ADMIN_PROTECTED', 'Không thể vô hiệu hóa ADMIN cuối cùng.');
  }
  return {
    getMe: userId => read(parse(id, userId)),
    async updateMe(userId, input) {
      const { profile } = parse(ownProfileSchema, input);
      const fields = {};
      for (const [key, column] of Object.entries({ phone: 'phone', avatarUrl: 'ava_storage_reference',
        dateOfBirth: 'date_of_birth', address: 'address' })) {
        if (profile[key] !== undefined) fields[column] = profile[key];
      }
      return database.transaction(async transaction => {
        const user = await target(userId, transaction);
        if (user.account_status !== 'ACTIVE') throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
        const updated = await repository.updateProfile(user.user_id, fields, transaction);
        if (!updated) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Không tìm thấy hồ sơ.');
        return read(user.user_id, transaction);
      });
    },
    async listRoles() {
      return (await repository.listRoles()).map(formatRole);
    },
    // Chức vụ đang dùng kèm số nhân sự đảm nhiệm mỗi chức vụ.
    async listPositions() {
      const positions = await repository.listActivePositions();
      const profiles = await repository.listProfilePositionIds();
      const countMap = {};
      for (const p of profiles) {
        const pid = String(p.position_id);
        countMap[pid] = (countMap[pid] || 0) + 1;
      }
      return positions.map(p => formatPosition(p, countMap[String(p.position_id)] || 0));
    },
    // Gợi ý mã NV tiếp theo từ số lớn nhất trong mã NV hoặc user_id hiện có.
    async getNextEmployeeCode() {
      const users = await repository.listEmployeeCodes();
      let maxNum = 0;
      for (const u of users) {
        const code = u.employee_code || '';
        const match = code.match(/(\d+)/);
        if (match) {
          const n = parseInt(match[1], 10);
          if (n > maxNum) maxNum = n;
        }
        const uid = Number(u.user_id);
        if (uid > maxNum) maxNum = uid;
      }
      return { code: `NV${String(maxNum + 1).padStart(3, '0')}` };
    },
    // Kiểm tra kiểu dữ liệu query danh sách; giá trị page/limit/sort sai vẫn dùng mặc định như trước.
    async listUsers(input) {
      const query = parse(listQuerySchema, input);
      const page = Math.max(1, parseInt(query.page, 10) || 1);
      const limit = Math.min(100, Math.max(10, parseInt(query.limit, 10) || 20));
      const { count, rows } = await repository.listUsers({
        isActive: query.isActive !== undefined && query.isActive !== '' ? query.isActive === 'true' : undefined,
        roleId: query.roleId && query.roleId !== 'all' ? query.roleId : undefined,
        internal: query.type === 'staff' ? true : query.type === 'customer' ? false : undefined,
        employmentStatus: query.employmentStatus && query.employmentStatus !== 'all' ? query.employmentStatus : undefined,
        search: query.search?.trim() || '',
        sortBy: query.sortBy || 'created_at',
        sortOrder: (query.order || 'desc').toUpperCase() === 'ASC' ? 'ASC' : 'DESC',
        limit,
        offset: (page - 1) * limit,
      });
      const items = rows.map(formatUserListItem);
      const totalPages = Math.ceil(count / limit) || 1;
      const meta = () => ({ page, limit, total: count, totalPages, hasNext: page < totalPages, hasPrev: page > 1 });
      // Giữ cả items/meta ở gốc và trong data như hợp đồng FE hiện tại.
      return { items, meta: meta(), success: true, code: 'USERS_RETRIEVED',
        message: 'Đã tải danh sách nhân sự thành công.', data: { items, meta: meta() } };
    },
    // Trả null khi không có người dùng; controller giữ phản hồi 404 cũ.
    async getUser(userId, viewerRole) {
      const user = await repository.findUserById(parse(id, userId));
      return user ? formatUser(user, viewerRole) : null;
    },
    // ADMIN sửa thông tin nhân sự; account và profile cập nhật trong cùng transaction.
    async update(actorId, userId, input) {
      const data = parse(updateSchema, input);
      return adminTransaction(actorId, PERMISSIONS.USER_MANAGE, async (transaction, actor) => {
        const user = await target(userId, transaction);
        await ensureScope(actor, [user.role?.role_code]);
        if (data.positionId) {
          const position = await repository.findPositionById(data.positionId, transaction);
          if (!position || position.is_active === false) throw new AppError(400, 'POSITION_NOT_FOUND', 'Chức vụ không hợp lệ.');
        }
        const accountUpdates = {};
        if (data.email !== undefined) accountUpdates.email = data.email;
        if (data.employeeCode !== undefined) accountUpdates.employee_code = data.employeeCode || null;
        if (Object.keys(accountUpdates).length > 0) await repository.updateRecord(user, accountUpdates, transaction);
        const profile = data.profile ?? {};
        const infoUpdates = {};
        if (data.fullName !== undefined) infoUpdates.full_name = data.fullName || user.username;
        if (data.department !== undefined) infoUpdates.department = data.department || null;
        if (data.positionId !== undefined) infoUpdates.position_id = data.positionId;
        if (data.hireDate !== undefined) infoUpdates.hire_date = data.hireDate;
        for (const [key, column] of Object.entries({ phone: 'phone', address: 'address', idCardNumber: 'id_card_number',
          dateOfBirth: 'date_of_birth', bankAccount: 'bank_account', bankName: 'bank_name' })) {
          if (profile[key] !== undefined) infoUpdates[column] = profile[key] || null;
        }
        if (Object.keys(infoUpdates).length > 0) {
          await repository.updateProfile(user.user_id, infoUpdates, transaction);
        }
        return read(user.user_id, transaction);
      });
    },
    async createPosition(actorId, input) {
      const data = parse(positionSchema, input);
      return adminTransaction(actorId, PERMISSIONS.POSITION_MANAGE, transaction => repository.createPosition({ name: data.name,
        description: data.description || null, default_salary: data.defaultSalary ?? null, is_active: true },
      transaction));
    },
    async updatePosition(actorId, positionId, input) {
      const data = parse(positionSchema.partial(), input);
      return adminTransaction(actorId, PERMISSIONS.POSITION_MANAGE, async transaction => {
        const position = await findPosition(positionId, transaction);
        const updates = {};
        if (data.name !== undefined) updates.name = data.name;
        if (data.description !== undefined) updates.description = data.description || null;
        if (data.defaultSalary !== undefined) updates.default_salary = data.defaultSalary;
        await repository.updateRecord(position, updates, transaction);
        return position;
      });
    },
    // Ẩn chức vụ (is_active=false) khi không còn nhân sự đảm nhiệm.
    async deactivatePosition(actorId, positionId) {
      return adminTransaction(actorId, PERMISSIONS.POSITION_MANAGE, async transaction => {
        const position = await findPosition(positionId, transaction);
        const inUse = await repository.countProfilesByPosition(position.position_id, transaction);
        if (inUse > 0) throw new AppError(422, 'POSITION_IN_USE', 'Chức vụ đang có nhân sự đảm nhiệm, không thể xóa.');
        await repository.updateRecord(position, { is_active: false }, transaction);
      });
    },
    async create(actorId, input) {
      const data = parse(createSchema, input);
      const passwordHash = await hashPassword(data.password);
      return adminTransaction(actorId, PERMISSIONS.USER_CREATE, async (transaction, actor) => {
        const role = data.roleIds?.length ? await repository.findRoleById(data.roleIds[0], transaction)
          : await repository.findRoleByCode('TECHNICIAN', transaction);
        if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'Vai trò không hợp lệ.');
        await ensureScope(actor, [role.role_code], 'Bạn chỉ được tạo tài khoản thuộc vai trò thấp hơn vai trò của mình.');
        const account = await repository.createAccount({ username: data.username, email: data.email,
          password_hash: passwordHash, role_id: role.role_id, account_status: 'ACTIVE',
          employee_code: data.employeeCode || null }, transaction);
        const profile = data.profile || {};
        await repository.createProfile({ user_id: account.user_id, full_name: data.fullName || data.username,
          department: data.department || 'Kỹ thuật', position_id: data.positionId || null,
          hire_date: data.hireDate || null, employment_status: data.employmentStatus || 'active',
          phone: profile.phone || null, address: profile.address || null,
          id_card_number: profile.idCardNumber || null, date_of_birth: profile.dateOfBirth || null,
          bank_account: profile.bankAccount || null, bank_name: profile.bankName || null }, transaction);
        return read(account.user_id, transaction);
      });
    },
    async updateStatus(actorId, userId, input) {
      const data = parse(statusSchema, input);
      return adminTransaction(actorId, PERMISSIONS.USER_MANAGE, async (transaction, actor) => {
        const user = await target(userId, transaction);
        await ensureScope(actor, [user.role?.role_code]);
        if (data.isActive === false) preventSelfLock(actor, user);
        await protectLastAdmin(user, data.isActive === false, transaction);
        if (data.isActive !== undefined) {
          await repository.updateRecord(user, { account_status: data.isActive ? 'ACTIVE' : 'LOCKED' }, transaction);
        }
        if (data.employmentStatus !== undefined) {
          await repository.updateProfile(user.user_id, { employment_status: data.employmentStatus }, transaction);
        }
        if (data.isActive === false) await sessionService.logoutAll(String(user.user_id));
        return read(user.user_id, transaction);
      });
    },
    async resetPassword(actorId, userId, input) {
      const { password } = parse(z.object({ password: z.string().min(8).max(64) }).strict(), input);
      const passwordHash = await hashPassword(password);
      return adminTransaction(actorId, PERMISSIONS.USER_MANAGE, async (transaction, actor) => {
        const user = await target(userId, transaction);
        await ensureScope(actor, [user.role?.role_code]);
        await repository.updateRecord(user, { password_hash: passwordHash }, transaction);
        const revokedSessions = await sessionService.logoutAll(String(user.user_id));
        return { code: 'PASSWORD_RESET_SUCCESS', message: 'Đặt lại mật khẩu thành công.', revokedSessions };
      });
    },
    async assignRole(actorId, userId, input) {
      const { roleId } = parse(z.object({ roleId: id }).strict(), input);
      return adminTransaction(actorId, PERMISSIONS.USER_ROLE_ASSIGN, async (transaction, actor) => {
        const user = await target(userId, transaction);
        const role = await repository.findRoleById(roleId, transaction);
        if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'Vai trò không hợp lệ.');
        // Cả role hiện tại lẫn role mới phải nằm dưới người thao tác: không tự nâng ai lên ngang/vượt mình.
        await ensureScope(actor, [user.role?.role_code, role.role_code],
          'Bạn chỉ được gán vai trò thấp hơn vai trò của mình.');
        await protectLastAdmin(user, role.role_code !== 'ADMIN', transaction);
        if (String(user.role_id) !== String(role.role_id)) {
          await repository.updateRecord(user, { role_id: role.role_id }, transaction);
          await sessionService.logoutAll(String(user.user_id));
        }
        return { success: true, message: 'Đã gán vai trò thành công.' };
      });
    },
    // Xóa mềm (LOCKED), chỉ trên tài khoản thuộc role thấp hơn người thao tác.
    async deactivate(actorId, userId) {
      return adminTransaction(actorId, PERMISSIONS.USER_UPDATE, async (transaction, actor) => {
        const user = await target(userId, transaction);
        preventSelfLock(actor, user);
        await ensureScope(actor, [user.role?.role_code], 'Bạn chỉ được khóa tài khoản thuộc vai trò thấp hơn vai trò của mình.');
        await protectLastAdmin(user, true, transaction);
        await repository.updateRecord(user, { account_status: 'LOCKED' }, transaction);
        await sessionService.logoutAll(String(user.user_id));
      });
    },
  };
}
