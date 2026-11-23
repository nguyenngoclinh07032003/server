import { Op, Transaction, fn, col, literal, where } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { likePattern } from '../../shared/utils/sql-like.js';

// categoryFields: danh sách trắng các cột được phép INSERT/UPDATE trong bảng hrmss.service_category.
const categoryFields = ['category_name', 'description', 'type_icon', 'icon', 'color_icon', 'is_active'];

// Truy vấn bảng service_category bằng Sequelize; không xóa cứng, chỉ đổi is_active.
export function createServiceCategoryRepository(context) {
  const { models, options } = ormContext(context);
  const { service_category: Category, service: Service } = models;
  return {
    // Danh sách danh mục có phân trang, tìm theo tên/mô tả (không phân biệt hoa thường), mới nhất trước.
    async listCategories({ page, limit, search, is_active }) {
      const filter = {};
      if (is_active !== undefined) filter.is_active = is_active;
      if (search) {
        const pattern = likePattern(search);
        filter[Op.or] = ['category_name', 'description'].map((column) => ({ [column]: { [Op.iLike]: pattern } }));
      }
      const result = await Category.findAndCountAll({
        ...options,
        attributes: ['category_id', 'category_name', 'type_icon', 'icon', 'color_icon', 'is_active', 'updated_at'],
        where: filter,
        order: [['category_id', 'DESC']],
        limit,
        offset: (page - 1) * limit,
        raw: true,
      });
      return { items: result.rows, total: result.count };
    },

    // forUpdate khóa dòng (NO KEY UPDATE) để tuần tự hóa sửa/bật tắt cùng một danh mục.
    findCategoryById(categoryId, { forUpdate = false } = {}) {
      if (forUpdate && !options.transaction) throw new TypeError('Transaction required for row lock');
      return Category.findOne({
        ...options,
        where: { category_id: categoryId },
        ...(forUpdate ? { lock: { level: Transaction.LOCK.NO_KEY_UPDATE, of: Category } } : {}),
        raw: true,
      });
    },

    // Dịch vụ của một danh mục cho màn chi tiết; activeOnly = chỉ dịch vụ đang bật (người xem công khai).
    listServicesByCategory(categoryId, { activeOnly = false } = {}) {
      return Service.findAll({
        ...options,
        attributes: ['service_id', 'service_name', 'base_price', 'is_active'],
        where: { category_id: categoryId, ...(activeOnly ? { is_active: true } : {}) },
        order: [['service_id', 'ASC']],
        raw: true,
      });
    },

    async existsCategoryName(categoryName, excludeCategoryId = null) {
      const count = await Category.count({
        ...options,
        where: {
          ...(excludeCategoryId ? { category_id: { [Op.ne]: excludeCategoryId } } : {}),
          [Op.and]: [where(fn('lower', fn('btrim', col('category_name'))), fn('lower', categoryName.trim()))],
        },
      });
      return count > 0;
    },

    // Tạo danh mục, trả về category_id dạng chuỗi.
    async insertCategory(input) {
      const created = await Category.create(
        Object.fromEntries(categoryFields.map((column) => [column, input[column]])),
        { ...options, fields: categoryFields },
      );
      return String(created.category_id);
    },

    // Chỉ cập nhật các trường được truyền (khác undefined); không có trường nào thì bỏ qua.
    // Bảng service_category không có trigger updated_at nên tự đặt thời điểm UTC giống default của DB.
    async updateCategory(categoryId, input) {
      const fields = categoryFields.filter((column) => input[column] !== undefined);
      if (fields.length === 0) return;
      await Category.update(
        {
          ...Object.fromEntries(fields.map((column) => [column, input[column]])),
          updated_at: literal("statement_timestamp() AT TIME ZONE 'UTC'"),
        },
        { ...options, where: { category_id: categoryId }, fields: [...fields, 'updated_at'] },
      );
    },
  };
}
