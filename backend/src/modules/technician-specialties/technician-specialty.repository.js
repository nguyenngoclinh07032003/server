import { Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Truy vấn chuyên môn thợ (technician_specialty) cùng tài khoản thợ và danh mục được gán.
export function createTechnicianSpecialtyRepository(context) {
  const { models, options } = ormContext(context);
  const { technician_specialty: Specialty, service_category: Category, user_account: Account, role: Role } = models;
  const requireTransaction = () => {
    if (!options.transaction) throw new TypeError('Transaction required for row lock');
  };
  return {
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

    async removeSpecialties(technicianId, categoryIds) {
      if (categoryIds.length === 0) return;
      await Specialty.destroy({ ...options, where: { technician_id: technicianId, category_id: categoryIds } });
    },

    async addSpecialties(technicianId, categoryIds, maintainedBy) {
      if (categoryIds.length === 0) return;
      await Specialty.bulkCreate(
        categoryIds.map((categoryId) => ({ technician_id: technicianId, category_id: categoryId, maintained_by: maintainedBy })),
        { ...options, fields: ['technician_id', 'category_id', 'maintained_by'] },
      );
    },
  };
}
