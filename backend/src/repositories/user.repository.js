import { Op, Transaction } from 'sequelize';
import { ormContext } from './orm-context.js';
import { toOwnProfile } from '../mappers/user.mapper.js';
import { toAccountRow } from '../mappers/repository.mapper.js';

// Truy vấn tài khoản/hồ sơ bằng Sequelize; mật khẩu chỉ được lấy trong luồng login.
export function createUserRepository(context) {
  const { models, database, options } = ormContext(context);
  const { user_account: Account, role: Role, user_information: Profile } = models;
  const includeRole = { model: Role, as: 'role', attributes: ['role_code', 'role_name'], required: true };
  const findAccount = async (where, extra = {}) => toAccountRow(await Account.findOne({
    ...options, where, include: [includeRole], ...extra,
  }));
  return {
    // Khóa chung vai trò ADMIN để các lần khóa tài khoản không cùng vô hiệu hóa ADMIN cuối.
    async lockAdminRole() {
      if (!options.transaction) throw new TypeError('Transaction required for role lock');
      // NO KEY UPDATE vẫn tuần tự hóa trạng thái, không chặn khóa FK khi tạo account mới.
      await Role.findOne({ ...options, where: { role_code: 'ADMIN' },
        lock: Transaction.LOCK.NO_KEY_UPDATE });
    },
    // Đếm ADMIN đang hoạt động ngay trong transaction cập nhật trạng thái.
    countActiveAdmins() {
      return Account.count({ ...options, where: { account_status: 'ACTIVE' },
        include: [{ ...includeRole, where: { role_code: 'ADMIN' } }] });
    },
    // DB tự cập nhật updated_at qua trigger; chỉ cho sửa trường trạng thái.
    async updateAccountStatus(userId, status) {
      await Account.update({ account_status: status },
        { ...options, where: { user_id: userId }, fields: ['account_status'] });
      return findAccount({ user_id: userId });
    },
    // Khóa chia sẻ tài khoản trong transaction, tránh trạng thái/quyền đổi giữa thao tác tạo user.
    findAccountByIdForShare(userId) {
      if (!options.transaction) throw new TypeError('Transaction required for account lock');
      return findAccount({ user_id: userId }, { lock: { level: Transaction.LOCK.SHARE, of: Account } });
    },
    // Để PostgreSQL tự sinh ID; vai trò chưa được cấu hình thì trả null.
    async insertAccount({ username, email, passwordHash, roleCode }) {
      const role = await Role.findOne({ ...options, where: { role_code: roleCode }, attributes: ['role_id'] });
      if (!role) return null;
      const account = await Account.create({ role_id: role.role_id, username, email,
        password_hash: passwordHash, account_status: 'ACTIVE' },
        { ...options, fields: ['role_id', 'username', 'email', 'password_hash', 'account_status'] });
      return String(account.user_id);
    },
    // Tạo hồ sơ trên cùng transaction với tài khoản.
    async insertProfile({ userId, full_name, phone, address = null }) {
      await Profile.create({ user_id: userId, full_name, phone, address },
        { ...options, fields: ['user_id', 'full_name', 'phone', 'address'] });
    },
    // userId chỉ lấy từ phiên đã xác thực, không lấy từ query/body do client gửi.
    async findOwnProfileByUserId(userId) {
      const account = await Account.findOne({ ...options, where: { user_id: userId, account_status: 'ACTIVE' },
        include: [includeRole, { model: Profile, as: 'profile', required: false }] });
      return toOwnProfile(account);
    },
    findAccountById: userId => findAccount({ user_id: userId }),
    // Bỏ default scope chỉ tại truy vấn nội bộ cần kiểm tra password_hash.
    async findCredentialsByIdentifier(identifier) {
      return toAccountRow(await Account.unscoped().findOne({ ...options,
        where: { [Op.or]: [{ username: identifier }, { email: identifier }] }, include: [includeRole] }));
    },
    findProfileByUserId(userId) {
      return Profile.findByPk(userId, { ...options, raw: true });
    },
    // Đếm và lấy trang trong cùng snapshot để tổng số không lệch khi dữ liệu thay đổi đồng thời.
    async listAccounts({ page, limit, search, role, status }) {
      const read = async transaction => {
        const where = {};
        if (status) where.account_status = status;
        if (search) {
          const pattern = '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
          where[Op.or] = ['username', 'email', '$profile.full_name$', '$profile.phone$']
            .map(column => ({ [column]: { [Op.iLike]: pattern } }));
        }
        const include = [{ ...includeRole, ...(role ? { where: { role_code: role } } : {}) },
          { model: Profile, as: 'profile', attributes: ['full_name', 'phone'], required: false }];
        const result = await Account.findAndCountAll({ transaction, where, include, subQuery: false,
          order: [['user_id', 'DESC']], limit, offset: (page - 1) * limit });
        return { items: result.rows.map(toAccountRow), total: String(result.count) };
      };
      return options.transaction ? read(options.transaction)
        : database.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ }, read);
    },

    // Cập nhật mật khẩu tài khoản.
    async updatePassword(userId, passwordHash) {
      await db.query(`UPDATE hrmss.${UserAccountModel.table}
        SET password_hash = $2, updated_at = (statement_timestamp() AT TIME ZONE 'UTC')
        WHERE user_id = $1`, [userId, passwordHash]);
    },

    // Cập nhật thông tin hồ sơ cá nhân.
    async updateProfile(userId, { full_name, phone, ava_storage_reference }) {
      const sets = [];
      const values = [userId];
      if (full_name !== undefined) {
        values.push(full_name);
        sets.push(`full_name = $${values.length}`);
      }
      if (phone !== undefined) {
        values.push(phone);
        sets.push(`phone = $${values.length}`);
      }
      if (ava_storage_reference !== undefined) {
        values.push(ava_storage_reference);
        sets.push(`ava_storage_reference = $${values.length}`);
      }
      if (sets.length === 0) return this.findProfileByUserId(userId);
      sets.push(`updated_at = (statement_timestamp() AT TIME ZONE 'UTC')`);
      await db.query(`UPDATE hrmss.${UserInformationModel.table}
        SET ${sets.join(', ')} WHERE user_id = $1`, values);
      return this.findProfileByUserId(userId);
    },
  };
}
