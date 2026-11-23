import { Op, Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Truy vấn chuyên môn thợ (technician_specialty) cùng tài khoản thợ và danh mục được gán.
export function createTechnicianSpecialtyRepository(context) {
  const { models, options } = ormContext(context);
  const {
    technician_specialty: Specialty, service_category: Category, service: Service,
    user_account: Account, user_information: Profile, role: Role,
  } = models;
  // Khóa dòng chỉ có tác dụng trong transaction: thiếu thì báo lỗi lập trình.
  const requireTransaction = () => {
    if (!options.transaction) throw new TypeError('Transaction required for row lock');
  };
  return {
    // Tài khoản kèm role_code (null nếu không có); user_id trả dạng chuỗi.
    // forUpdate khóa dòng tài khoản để hai lần PUT chuyên môn cho cùng thợ chạy tuần tự.
    async findTechnicianAccount(userId, { forUpdate = false } = {}) {
      if (forUpdate) requireTransaction();
      const account = await Account.findOne({
        ...options,
        attributes: ['user_id', 'account_status'],
        where: { user_id: userId },
        include: [{ model: Role, as: 'role', attributes: ['role_code'], required: true }],
        ...(forUpdate ? { lock: { level: Transaction.LOCK.NO_KEY_UPDATE, of: Account } } : {}),
      });
      if (!account) return null;
      return { user_id: String(account.user_id), account_status: account.account_status, role_code: account.role.role_code };
    },

    // Chuyên môn đã gán cho thợ, kèm tên và trạng thái danh mục.
    listSpecialties(technicianId) {
      return Specialty.findAll({
        ...options,
        where: { technician_id: technicianId },
        include: [{ model: Category, as: 'category', attributes: ['category_name', 'is_active'], required: true }],
        order: [['category_id', 'ASC']],
        raw: true,
        nest: true,
      });
    },

    // Khóa chia sẻ danh mục sắp gán để không bị tắt giữa lúc kiểm tra và ghi.
    findCategoriesForAssignment(categoryIds) {
      requireTransaction();
      return Category.findAll({
        ...options,
        attributes: ['category_id', 'is_active'],
        where: { category_id: categoryIds },
        lock: { level: Transaction.LOCK.SHARE, of: Category },
        raw: true,
      });
    },

    // Dịch vụ kèm danh mục của nó; trạng thái bật/tắt do service kiểm tra.
    findServiceWithCategory(serviceId) {
      return Service.findOne({
        ...options,
        attributes: ['service_id', 'category_id', 'is_active'],
        where: { service_id: serviceId },
        include: [{ model: Category, as: 'category', attributes: ['category_id', 'category_name', 'is_active'], required: true }],
        raw: true,
        nest: true,
      });
    },

    // Thợ được nối với danh mục trong technician_specialty: role TECHNICIAN, tài khoản ACTIVE,
    // hồ sơ nhân sự đang làm (employment_status = 'active'; tài khoản chưa có hồ sơ vẫn được tính).
    listTechniciansByCategory(categoryId) {
      return Account.findAll({
        ...options,
        attributes: ['user_id', 'username'],
        where: {
          account_status: 'ACTIVE',
          [Op.or]: [{ '$profile.employment_status$': 'active' }, { '$profile.user_id$': null }],
        },
        include: [
          { model: Role, as: 'role', attributes: [], where: { role_code: 'TECHNICIAN' }, required: true },
          { model: Specialty, as: 'specialties', attributes: [], where: { category_id: categoryId }, required: true },
          { model: Profile, as: 'profile', attributes: ['full_name', 'phone', 'work_area', 'ava_storage_reference'], required: false },
        ],
        order: [['user_id', 'ASC']],
        raw: true,
        nest: true,
      });
    },

    // Bỏ các chuyên môn (danh mục) khỏi thợ; danh sách rỗng thì bỏ qua.
    async removeSpecialties(technicianId, categoryIds) {
      if (categoryIds.length === 0) return;
      await Specialty.destroy({ ...options, where: { technician_id: technicianId, category_id: categoryIds } });
    },

    // Gán thêm chuyên môn cho thợ, ghi người gán (maintained_by); danh sách rỗng thì bỏ qua.
    async addSpecialties(technicianId, categoryIds, maintainedBy) {
      if (categoryIds.length === 0) return;
      await Specialty.bulkCreate(
        categoryIds.map((categoryId) => ({ technician_id: technicianId, category_id: categoryId, maintained_by: maintainedBy })),
        { ...options, fields: ['technician_id', 'category_id', 'maintained_by'] },
      );
    },
  };
}
