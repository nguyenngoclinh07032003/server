import { Transaction } from 'sequelize';
import { z } from 'zod';
import { getModels } from '../models/sequelize.models.js';
import { sequelize } from '../config/sequelize.js';
import { hashPassword } from '../utils/password.js';
import { AppError } from '../utils/app-error.js';
import { formatUser } from '../mappers/users.mapper.js';
import { userIdSchema } from '../validators/user-query.validator.js';

const id = z.union([userIdSchema, z.number().int().positive().safe()]).transform(String);
const optionalText = max => z.string().trim().max(max).nullable().optional();
const ownProfileSchema = z.object({ profile: z.object({
  phone: optionalText(30), avatarUrl: optionalText(255), address: optionalText(500),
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
const statusSchema = z.object({ isActive: z.boolean().optional(),
  employmentStatus: z.enum(['active', 'terminated', 'on_leave']).optional(),
}).strict().refine(value => Object.keys(value).length > 0);
function parse(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) throw new AppError(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ.',
    result.error.issues.map(issue => ({ field: issue.path.join('.'), message: issue.message })));
  return result.data;
}

export function createUsersService({ models = getModels(), database = sequelize, sessionService } = {}) {
  const { user_account: Account, user_information: Profile, role: Role, position: Position } = models;
  const include = [{ model: Role, as: 'role' },
    { model: Profile, as: 'profile', include: [{ model: Position, as: 'position' }] }];
  async function read(userId, transaction) {
    const user = await Account.findByPk(userId, { include, transaction });
    if (!user) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy người dùng.');
    return formatUser(user);
  }
  // Dùng cùng khóa role ADMIN với admin-account service để bảo vệ giữa cả hai nhóm API.
  async function adminTransaction(actorId, work) {
    return database.transaction(async transaction => {
      await Role.findOne({ where: { role_code: 'ADMIN' }, transaction, lock: Transaction.LOCK.NO_KEY_UPDATE });
      const actor = await Account.findByPk(parse(id, actorId), { transaction,
        include: [{ model: Role, as: 'role' }], lock: { level: Transaction.LOCK.SHARE, of: Account } });
      if (!actor || actor.account_status !== 'ACTIVE') throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
      if (actor.role?.role_code !== 'ADMIN') throw new AppError(403, 'FORBIDDEN', 'Chỉ ADMIN được thực hiện.');
      return work(transaction);
    });
  }
  async function target(userId, transaction) {
    const user = await Account.findByPk(parse(id, userId), { transaction,
      include: [{ model: Role, as: 'role' }], lock: { level: Transaction.LOCK.UPDATE, of: Account } });
    if (!user) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy người dùng.');
    return user;
  }
  async function protectLastAdmin(user, removingAdmin, transaction) {
    if (!removingAdmin || user.role?.role_code !== 'ADMIN' || user.account_status !== 'ACTIVE') return;
    const count = await Account.count({ transaction, where: { account_status: 'ACTIVE' },
      include: [{ model: Role, as: 'role', where: { role_code: 'ADMIN' } }] });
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
        const [updated] = await Profile.update(fields, { where: { user_id: user.user_id }, transaction });
        if (!updated) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Không tìm thấy hồ sơ.');
        return read(user.user_id, transaction);
      });
    },
    async create(actorId, input) {
      const data = parse(createSchema, input);
      const passwordHash = await hashPassword(data.password);
      return adminTransaction(actorId, async transaction => {
        const role = data.roleIds?.length ? await Role.findByPk(data.roleIds[0], { transaction })
          : await Role.findOne({ where: { role_code: 'TECHNICIAN' }, transaction });
        if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'Vai trò không hợp lệ.');
        const account = await Account.create({ username: data.username, email: data.email,
          password_hash: passwordHash, role_id: role.role_id, account_status: 'ACTIVE',
          employee_code: data.employeeCode || null }, { transaction });
        const profile = data.profile || {};
        await Profile.create({ user_id: account.user_id, full_name: data.fullName || data.username,
          department: data.department || 'Kỹ thuật', position_id: data.positionId || null,
          hire_date: data.hireDate || null, employment_status: data.employmentStatus || 'active',
          phone: profile.phone || null, address: profile.address || null,
          id_card_number: profile.idCardNumber || null, date_of_birth: profile.dateOfBirth || null,
          bank_account: profile.bankAccount || null, bank_name: profile.bankName || null }, { transaction });
        return read(account.user_id, transaction);
      });
    },
    async updateStatus(actorId, userId, input) {
      const data = parse(statusSchema, input);
      return adminTransaction(actorId, async transaction => {
        const user = await target(userId, transaction);
        await protectLastAdmin(user, data.isActive === false, transaction);
        if (data.isActive !== undefined) await user.update({ account_status: data.isActive ? 'ACTIVE' : 'LOCKED' }, { transaction });
        if (data.employmentStatus !== undefined) await Profile.update({ employment_status: data.employmentStatus },
          { where: { user_id: user.user_id }, transaction });
        if (data.isActive === false) await sessionService.logoutAll(String(user.user_id));
        return read(user.user_id, transaction);
      });
    },
    async resetPassword(actorId, userId, input) {
      const { password } = parse(z.object({ password: z.string().min(8).max(64) }).strict(), input);
      const passwordHash = await hashPassword(password);
      return adminTransaction(actorId, async transaction => {
        const user = await target(userId, transaction);
        await user.update({ password_hash: passwordHash }, { transaction });
        const revokedSessions = await sessionService.logoutAll(String(user.user_id));
        return { code: 'PASSWORD_RESET_SUCCESS', message: 'Đặt lại mật khẩu thành công.', revokedSessions };
      });
    },
    async assignRole(actorId, userId, input) {
      const { roleId } = parse(z.object({ roleId: id }).strict(), input);
      return adminTransaction(actorId, async transaction => {
        const user = await target(userId, transaction);
        const role = await Role.findByPk(roleId, { transaction });
        if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'Vai trò không hợp lệ.');
        await protectLastAdmin(user, role.role_code !== 'ADMIN', transaction);
        if (String(user.role_id) !== String(role.role_id)) {
          await user.update({ role_id: role.role_id }, { transaction });
          await sessionService.logoutAll(String(user.user_id));
        }
        return { success: true, message: 'Đã gán vai trò thành công.' };
      });
    },
    async deactivate(actorId, userId) {
      return adminTransaction(actorId, async transaction => {
        const user = await target(userId, transaction);
        await protectLastAdmin(user, true, transaction);
        await user.update({ account_status: 'LOCKED' }, { transaction });
        await sessionService.logoutAll(String(user.user_id));
      });
    },
  };
}
