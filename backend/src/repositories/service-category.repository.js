import { Op } from 'sequelize';
import { ormContext } from './orm-context.js';

export function createServiceCategoryRepository(context) {
  const { models, options } = ormContext(context);
  const Category = models.service_category;

  return {
    /**
     * Lấy danh sách danh mục có phân trang, tìm kiếm và lọc trạng thái.
     */
    async listCategories({ page = 1, limit = 20, search, is_active } = {}) {
      const offset = (page - 1) * limit;
      const where = {};

      if (is_active !== undefined) {
        where.is_active = is_active;
      }

      if (search && search.trim()) {
        const keyword = `%${search.trim()}%`;
        where[Op.or] = [
          { category_name: { [Op.iLike]: keyword } },
          { description: { [Op.iLike]: keyword } },
        ];
      }

      const { count, rows } = await Category.findAndCountAll({
        ...options,
        where,
        limit,
        offset,
        order: [['category_id', 'ASC']],
        raw: true,
      });

      return {
        items: rows,
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit) || 1,
      };
    },

    /**
     * Tìm danh mục theo ID.
     */
    findCategoryById(id) {
      return Category.findByPk(id, {
        ...options,
        raw: true,
      });
    },

    /**
     * Tìm danh mục theo tên (hỗ trợ kiểm tra trùng tên khi tạo/sửa).
     */
    findCategoryByName(name, excludeId = null) {
      const where = {
        category_name: { [Op.iLike]: name.trim() },
      };
      if (excludeId !== null && excludeId !== undefined) {
        where.category_id = { [Op.ne]: excludeId };
      }
      return Category.findOne({
        ...options,
        where,
        raw: true,
      });
    },

    /**
     * Tạo danh mục mới (mặc định is_active = true).
     */
    async createCategory({ category_name, description = null, is_active = true }) {
      const created = await Category.create(
        {
          category_name: category_name.trim(),
          description: description ? description.trim() : null,
          is_active,
        },
        options,
      );
      return created.get({ plain: true });
    },

    /**
     * Cập nhật thông tin danh mục.
     */
    async updateCategory(id, { category_name, description }) {
      const updateData = {};
      if (category_name !== undefined) updateData.category_name = category_name.trim();
      if (description !== undefined) updateData.description = description !== null ? description.trim() : null;

      await Category.update(updateData, {
        ...options,
        where: { category_id: id },
      });
      return this.findCategoryById(id);
    },

    /**
     * Bật/tắt trạng thái danh mục.
     */
    async updateCategoryStatus(id, isActive) {
      await Category.update(
        { is_active: isActive },
        {
          ...options,
          where: { category_id: id },
        },
      );
      return this.findCategoryById(id);
    },
  };
}

