import { Op, Transaction, literal } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { likePattern } from '../../shared/utils/sql-like.js';
import { toOwnProfile } from './user.mapper.js';
import { toAccountRow } from './repository.mapper.js';

// Truy vấn tài khoản/hồ sơ bằng Sequelize; mật khẩu chỉ được lấy trong luồng login.
export function createUserRepository(context) {
  const { models, database, options } = ormContext(context);
  const { user_account: Account, role: Role, user_information: Profile } = models;
  const includeRole = { model: Role, as: 'role', attributes: ['role_code', 'role_name'], required: true };
  // Tìm một tài khoản kèm role theo điều kiện; trả dòng đã chuẩn hóa (không kèm password_hash) hoặc null.
  const findAccount = async (where, extra = {}) => {
    const result = await Account.findOne({
      ...options,
      where,
      include: [includeRole],
      ...extra,
    });
    return toAccountRow(result);
  };
  return {
    // Khóa chung vai trò ADMIN để các lần khóa tài khoản không cùng vô hiệu hóa ADMIN cuối.
    async lockAdminRole() {
      if (!options.transaction) throw new TypeError('Transaction required for role lock');
      // NO KEY UPDATE vẫn tuần tự hóa trạng thái, không chặn khóa FK khi tạo account mới.
      await Role.findOne({ ...options, where: { role_code: 'ADMIN' }, lock: Transaction.LOCK.NO_KEY_UPDATE });
    },
    // Đếm ADMIN đang hoạt động ngay trong transaction cập nhật trạng thái.
    countActiveAdmins() {
      return Account.count({
        ...options,
        where: { account_status: 'ACTIVE' },
        include: [{ ...includeRole, where: { role_code: 'ADMIN' } }],
      });
    },
    // DB tự cập nhật updated_at qua trigger; chỉ cho sửa trường trạng thái.
    async updateAccountStatus(userId, status) {
      await Account.update(
        { account_status: status },
        { ...options, where: { user_id: userId }, fields: ['account_status'] },
      );
      return findAccount({ user_id: userId });
    },
    // Khóa chia sẻ tài khoản trong transaction, tránh trạng thái/quyền đổi giữa thao tác tạo user.
    findAccountByIdForShare(userId) {
      if (!options.transaction) throw new TypeError('Transaction required for account lock');
      return findAccount({ user_id: userId }, { lock: { level: Transaction.LOCK.SHARE, of: Account } });
    },
    // Để PostgreSQL tự sinh ID; vai trò chưa được cấu hình thì trả null.
    async insertAccount({ username, email, passwordHash, roleCode }) {
      const role = await Role.findOne({
        ...options,
        where: { role_code: roleCode },
        attributes: ['role_id'],
      });
      if (!role) return null;
      const account = await Account.create(
        { role_id: role.role_id, username, email, password_hash: passwordHash, account_status: 'ACTIVE' },
        { ...options, fields: ['role_id', 'username', 'email', 'password_hash', 'account_status'] },
      );
      return String(account.user_id);
    },
    // Hồ sơ khách cho tài khoản CUSTOMER vừa tạo: nối với khách tổng đài cùng SĐT chưa có tài khoản
    // (giữ lịch sử đơn, sổ địa chỉ), không có thì tạo mới. phones: các dạng 0… / +84… của cùng một SĐT.
    // Lưu ý: có nhiều khách trùng SĐT thì nối với khách mới nhất (customer_id lớn nhất).
    async linkOrCreateCustomer({ userId, name, phones, email }) {
      const Customer = models.customer;
      const existing = await Customer.findOne({
        ...options, where: { phone: { [Op.in]: phones }, user_id: null }, order: [['customer_id', 'DESC']],
        ...(options.transaction ? { lock: Transaction.LOCK.UPDATE } : {}),
      });
      if (existing) {
        await existing.update({ user_id: userId, customer_name: name, email }, { ...options });
        return { customer_id: String(existing.customer_id), linked: true };
      }
      const created = await Customer.create({ user_id: userId, customer_name: name, phone: phones[0], email }, { ...options });
      return { customer_id: String(created.customer_id), linked: false };
    },
    // Tạo hồ sơ (user_information); gọi trên cùng transaction với tài khoản.
    async insertProfile({ userId, full_name, phone, address = null }) {
      await Profile.create(
        { user_id: userId, full_name, phone, address },
        { ...options, fields: ['user_id', 'full_name', 'phone', 'address'] },
      );
    },
    // userId chỉ lấy từ phiên đã xác thực, không lấy từ query/body do client gửi.
    async findOwnProfileByUserId(userId) {
      const account = await Account.findOne({
        ...options,
        where: { user_id: userId, account_status: 'ACTIVE' },
        include: [includeRole, { model: Profile, as: 'profile', required: false }],
      });
      return toOwnProfile(account);
    },
    // Tài khoản theo ID (mọi trạng thái), không có thì null.
    findAccountById: (userId) => findAccount({ user_id: userId }, { raw: true, nest: true }),
    // Tìm theo username hoặc email (đã chuẩn hóa chữ thường), kèm password_hash, mọi trạng thái.
    // Bỏ default scope chỉ tại truy vấn nội bộ cần kiểm tra password_hash.
    async findCredentialsByIdentifier(identifier) {
      const result = await Account.unscoped().findOne({
        ...options,
        where: { [Op.or]: [{ username: identifier }, { email: identifier }] },
        include: [includeRole],
      });
      return toAccountRow(result);
    },
    // Dòng user_information thô theo user_id; không có thì null.
    findProfileByUserId(userId) {
      return Profile.findByPk(userId, { ...options, raw: true });
    },
    // Đếm và lấy trang trong cùng snapshot để tổng số không lệch khi dữ liệu thay đổi đồng thời.
    async listAccounts({ page, limit, search, role, status }) {
      const read = async (transaction) => {
        const where = {};
        if (status) where.account_status = status;
        if (search) {
          const pattern = likePattern(search);
          where[Op.or] = ['username', 'email', '$profile.full_name$', '$profile.phone$'].map((column) => ({
            [column]: { [Op.iLike]: pattern },
          }));
        }
        const include = [
          { ...includeRole, ...(role ? { where: { role_code: role } } : {}) },
          { model: Profile, as: 'profile', attributes: ['full_name', 'phone'], required: false },
        ];
        const result = await Account.findAndCountAll({
          transaction,
          attributes: ['user_id', 'role_id', 'username', 'email', 'account_status', 'last_login_at',
            'created_at', 'updated_at'],
          where,
          include,
          subQuery: false,
          order: [['user_id', 'DESC']],
          limit,
          offset: (page - 1) * limit,
        });
        return { items: result.rows.map(toAccountRow), total: String(result.count) };
      };
      return options.transaction
        ? read(options.transaction)
        : database.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ }, read);
    },

    // Tài khoản kèm password_hash theo ID; trong transaction thì khóa dòng (FOR UPDATE) để đổi mật khẩu/trạng thái an toàn.
    async findCredentialsByUserId(userId) {
      const result = await Account.unscoped().findOne({
        ...options,
        where: { user_id: userId },
        include: [includeRole],
        lock: options.transaction ? { level: Transaction.LOCK.UPDATE, of: Account } : undefined,
      });
      return toAccountRow(result);
    },
    // Ghi thời điểm đăng nhập thành công theo giờ UTC của DB (cột TIMESTAMP không múi giờ).
    async updateLastLogin(userId) {
      await Account.update(
        { last_login_at: literal("statement_timestamp() AT TIME ZONE 'UTC'") },
        { ...options, where: { user_id: userId }, fields: ['last_login_at'] },
      );
    },
    // (App) Số đơn còn đang xử lý của khách gắn với tài khoản: chặn tự xóa tài khoản khi còn đơn mở.
    async countOpenCustomerRequests(userId) {
      const [rows] = await database.query(
        `SELECT count(*)::int AS n FROM hrmss.service_request r
           JOIN hrmss.customer c ON c.customer_id = r.customer_id
          WHERE c.user_id = :userId
            AND r.request_status NOT IN ('COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF')`,
        { ...options, replacements: { userId } },
      );
      return Number(rows?.[0]?.n ?? 0);
    },
    // Xóa cứng tài khoản; user_information và user_location_state bị xóa theo ON DELETE CASCADE.
    async deleteAccount(userId) {
      return Account.destroy({ ...options, where: { user_id: userId } });
    },
    // Ghi password_hash mới (đã băm ở service).
    async updatePassword(userId, passwordHash) {
      await Account.update(
        { password_hash: passwordHash },
        { ...options, where: { user_id: userId }, fields: ['password_hash'] },
      );
    },
    // Sửa hồ sơ (chỉ full_name, phone, ava_storage_reference) rồi đọc lại; không có hồ sơ thì null.
    async updateProfile(userId, input) {
      await Profile.update(input, {
        ...options,
        where: { user_id: userId },
        fields: ['full_name', 'phone', 'ava_storage_reference'],
      });
      return this.findProfileByUserId(userId);
    },
    // Email + cờ email_verified (NULL coi như false) của tài khoản; không có thì null.
    // Lưu ý: không lấy full_name, nên mail OTP luôn chào bằng username.
    async getEmailVerificationStatus(userId) {
      const [rows] = await database.query(
        'SELECT user_id, username, email, COALESCE(email_verified, FALSE) AS email_verified FROM hrmss.user_account WHERE user_id = :userId LIMIT 1',
        { ...options, replacements: { userId } },
      );
      return rows?.[0] || null;
    },
    // Đánh dấu email đã xác thực rồi đọc lại trạng thái.
    async markEmailVerified(userId) {
      await database.query(
        'UPDATE hrmss.user_account SET email_verified = TRUE WHERE user_id = :userId',
        { ...options, replacements: { userId } },
      );
      return this.getEmailVerificationStatus(userId);
    },
  };
}
