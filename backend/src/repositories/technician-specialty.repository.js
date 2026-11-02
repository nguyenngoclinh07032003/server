import { Op } from 'sequelize';
import { ormContext } from './orm-context.js';

export function createTechnicianSpecialtyRepository(context) {
  const { models, options } = ormContext(context);
  const { technician_specialty: Specialty, service_category: Category, user_account: Account, role: Role } = models;

  return {
    /**
     * Tìm tài khoản kèm vai trò (role) để kiểm tra hợp lệ trước khi gán chuyên môn.
     */
    async findTechnicianAccount(technicianId) {
      return Account.findOne({
        ...options,
        where: { user_id: technicianId },
        include: [{ model: Role, as: 'role', attributes: ['role_id', 'role_code', 'role_name'] }],
      });
    },

    /**
     * Lấy danh sách chuyên môn của một kỹ thuật viên kèm thông tin danh mục dịch vụ.
     */
    async findSpecialtiesByTechnicianId(technicianId) {
      const rows = await Specialty.findAll({
        ...options,
        where: { technician_id: technicianId },
        include: [
          {
            model: Category,
            as: 'category',
            attributes: ['category_id', 'category_name', 'description', 'is_active', 'created_at', 'updated_at'],
          },
        ],
        order: [['category_id', 'ASC']],
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    /**
     * Tìm danh sách các danh mục theo mảng ID.
     */
    async findCategoriesByIds(categoryIds) {
      return Category.findAll({
        ...options,
        where: {
          category_id: { [Op.in]: categoryIds },
        },
        raw: true,
      });
    },

    /**
     * Thay thế toàn bộ danh sách chuyên môn của thợ trong Transaction.
     * categoryIds: [] nghĩa là gỡ bỏ toàn bộ chuyên môn.
     */
    async replaceSpecialties(technicianId, categoryIds, maintainedBy, tx) {
      const opts = tx ? { transaction: tx } : options;

      // 1. Xóa toàn bộ chuyên môn cũ của thợ
      await Specialty.destroy({
        ...opts,
        where: { technician_id: technicianId },
      });

      // 2. Nếu có danh sách mới, chèn hàng loạt (bulkCreate)
      if (categoryIds && categoryIds.length > 0) {
        const records = categoryIds.map((cid) => ({
          technician_id: technicianId,
          category_id: cid,
          maintained_by: maintainedBy,
        }));
        await Specialty.bulkCreate(records, opts);
      }

      // 3. Trả về danh sách chuyên môn mới nhất
      return Specialty.findAll({
        ...opts,
        where: { technician_id: technicianId },
        include: [
          {
            model: Category,
            as: 'category',
            attributes: ['category_id', 'category_name', 'description', 'is_active', 'created_at', 'updated_at'],
          },
        ],
        order: [['category_id', 'ASC']],
      });
    },
  };
}

