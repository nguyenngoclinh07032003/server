import { Op, Transaction } from 'sequelize';
import { getModels } from '../../db/sequelize.models.js';
import { likePattern } from '../../shared/utils/sql-like.js';

// Truy vấn tài khoản/hồ sơ/chức vụ cho màn quản trị nhân sự; service truyền transaction khi cần khóa dòng.
export function createUsersRepository({ models = getModels() } = {}) {
  const { user_account: Account, user_information: Profile, role: Role, position: Position } = models;
  const detailInclude = [{ model: Role, as: 'role' },
    { model: Profile, as: 'profile', include: [{ model: Position, as: 'position' }] }];
  // Cột được phép sắp xếp (sortBy); giá trị khác rơi về created_at.
  const sortColumns = { username: ['username'], employee_code: ['employee_code'], last_login_at: ['last_login_at'],
    full_name: [{ model: Profile, as: 'profile' }, 'full_name'],
    department: [{ model: Profile, as: 'profile' }, 'department'],
    hire_date: [{ model: Profile, as: 'profile' }, 'hire_date'] };

  return {
    // Mọi vai trò, sắp theo role_id.
    listRoles() {
      return Role.findAll({ order: [['role_id', 'ASC']] });
    },

    // roleId: chỉ lấy chức vụ dùng được cho role đó = thuộc role đó hoặc chưa gắn role (role_id NULL).
    listActivePositions({ roleId } = {}) {
      const where = { is_active: true };
      if (roleId) where[Op.or] = [{ role_id: roleId }, { role_id: null }];
      return Position.findAll({ where, include: [{ model: Role, as: 'role' }], order: [['name', 'ASC']] });
    },

    // Chỉ lấy position_id của hồ sơ để đếm số nhân sự theo chức vụ.
    listProfilePositionIds() {
      return Profile.findAll({ attributes: ['position_id'], where: { position_id: { [Op.ne]: null } }, raw: true });
    },

    // user_id + employee_code của mọi tài khoản, để tính mã NV tiếp theo.
    listEmployeeCodes() {
      return Account.findAll({ attributes: ['user_id', 'employee_code'], raw: true });
    },

    // Bộ lọc đã được service kiểm tra; profile bắt buộc khi lọc theo employmentStatus.
    listUsers({ isActive, roleId, internal, employmentStatus, search, sortBy, sortOrder, limit, offset }) {
      const where = {};
      if (isActive !== undefined) where.account_status = isActive ? 'ACTIVE' : { [Op.ne]: 'ACTIVE' };
      if (roleId) where.role_id = roleId;
      const profileWhere = employmentStatus ? { employment_status: employmentStatus } : undefined;
      if (search) {
        // Thoát ký tự đại diện LIKE để tìm đúng chuỗi người dùng nhập.
        const pattern = likePattern(search);
        where[Op.or] = ['username', 'email', 'employee_code', '$profile.full_name$', '$profile.department$',
          '$profile.phone$'].map(column => ({ [column]: { [Op.iLike]: pattern } }));
      }
      return Account.findAndCountAll({
        where,
        include: [
          // internal: true = chỉ nhân sự nội bộ, false = chỉ khách hàng (role.is_internal).
          { model: Role, as: 'role', attributes: ['role_id', 'role_code', 'role_name'],
            ...(internal === undefined ? {} : { where: { is_internal: internal }, required: true }) },
          // Chỉ lấy tên/SĐT cho bảng; các cột hồ sơ khác vẫn dùng được trong lọc, tìm kiếm và sắp xếp.
          { model: Profile, as: 'profile', attributes: ['full_name', 'phone'], where: profileWhere,
            required: Boolean(profileWhere) },
        ],
        order: [[...(Object.hasOwn(sortColumns, sortBy) ? sortColumns[sortBy] : ['created_at']), sortOrder]],
        limit,
        offset,
        distinct: true,
        subQuery: false,
      });
    },

    // Tài khoản kèm role, hồ sơ và chức vụ; dùng cho chi tiết và kết quả sau khi ghi.
    findUserById(userId, transaction) {
      return Account.findByPk(userId, { include: detailInclude, transaction });
    },

    // Dùng cùng khóa role ADMIN với admin-account service để bảo vệ giữa cả hai nhóm API.
    lockAdminRole(transaction) {
      return Role.findOne({ where: { role_code: 'ADMIN' }, transaction, lock: Transaction.LOCK.NO_KEY_UPDATE });
    },

    // Tài khoản kèm role, khóa FOR SHARE (đọc người thao tác, chặn sửa đồng thời).
    findAccountForShare(userId, transaction) {
      return Account.findByPk(userId, { transaction,
        include: [{ model: Role, as: 'role' }], lock: { level: Transaction.LOCK.SHARE, of: Account } });
    },

    // Tài khoản kèm role, khóa FOR UPDATE (tài khoản sắp bị sửa).
    findAccountForUpdate(userId, transaction) {
      return Account.findByPk(userId, { transaction,
        include: [{ model: Role, as: 'role' }], lock: { level: Transaction.LOCK.UPDATE, of: Account } });
    },

    // Số tài khoản ADMIN đang ACTIVE.
    countActiveAdmins(transaction) {
      return Account.count({ transaction, where: { account_status: 'ACTIVE' },
        include: [{ model: Role, as: 'role', where: { role_code: 'ADMIN' } }] });
    },

    // Tìm role theo id / theo mã; không có thì null.
    findRoleById(roleId, transaction) {
      return Role.findByPk(roleId, { transaction });
    },

    findRoleByCode(roleCode, transaction) {
      return Role.findOne({ where: { role_code: roleCode }, transaction });
    },

    // Chức vụ kèm role; không có thì null.
    findPositionById(positionId, transaction) {
      return Position.findByPk(positionId, { transaction, include: [{ model: Role, as: 'role' }] });
    },

    // Số hồ sơ đang giữ chức vụ này.
    countProfilesByPosition(positionId, transaction) {
      return Profile.count({ where: { position_id: positionId }, transaction });
    },

    // Số nhân sự đang giữ chức vụ này nhưng có role KHÁC roleId (chặn đổi role của chức vụ làm lệch dữ liệu).
    countHoldersWithOtherRole(positionId, roleId, transaction) {
      return Account.count({ transaction, where: { role_id: { [Op.ne]: roleId } },
        include: [{ model: Profile, as: 'profile', required: true, attributes: [], where: { position_id: positionId } }] });
    },

    // Thêm tài khoản / hồ sơ / chức vụ (dữ liệu đã chuẩn bị ở service).
    createAccount(data, transaction) {
      return Account.create(data, { transaction });
    },

    createProfile(data, transaction) {
      return Profile.create(data, { transaction });
    },

    createPosition(data, transaction) {
      return Position.create(data, { transaction });
    },

    // Trả số dòng hồ sơ đã cập nhật (0 khi chưa có user_information).
    async updateProfile(userId, fields, transaction) {
      const [updated] = await Profile.update(fields, { where: { user_id: userId }, transaction });
      return updated;
    },

    // Cập nhật bản ghi account/position đã khóa trong cùng transaction.
    updateRecord(record, changes, transaction) {
      return record.update(changes, { transaction });
    },
  };
}
