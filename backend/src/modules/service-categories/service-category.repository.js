// Op, Transaction, fn, col, literal, where: các hàm tiện ích tạo điều kiện SQL và khóa dòng của Sequelize.
import { Op, Transaction, fn, col, literal, where } from 'sequelize';
// ormContext: lấy models Sequelize và options transaction hiện hành.
import { ormContext } from '../../db/orm-context.js';
// likePattern: escape ký tự đặc biệt (% và _) trước khi dùng ILIKE tìm kiếm.
import { likePattern } from '../../shared/utils/sql-like.js';

// categoryFields: danh sách trắng các cột được phép INSERT/UPDATE trong bảng hrmss.service_category.
const categoryFields = ['category_name', 'description', 'type_icon', 'icon', 'color_icon', 'is_active'];

// Truy vấn bảng service_category bằng Sequelize; không xóa cứng, chỉ đổi is_active.
export function createServiceCategoryRepository(context) {
  const { models, options } = ormContext(context);
  // Category: bảng hrmss.service_category; Service: bảng hrmss.service (dùng khi lấy danh sách dịch vụ thuộc danh mục).
  const { service_category: Category, service: Service } = models;
  return {
    // listCategories: lọc theo is_active và từ khóa search (ILIKE trên tên hoặc mô tả), phân trang theo category_id giảm dần.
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

    // So sánh tên không phân biệt hoa thường và bỏ khoảng trắng hai đầu; excludeCategoryId bỏ qua chính nó khi cập nhật.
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

    // insertCategory: chèn bản ghi danh mục mới chỉ lấy các cột trong categoryFields, trả về category_id dạng chuỗi.
    async insertCategory(input) {
      const created = await Category.create(
        Object.fromEntries(categoryFields.map((column) => [column, input[column]])),
        { ...options, fields: categoryFields },
      );
      return String(created.category_id);
    },

    // Bảng service_category không có trigger updated_at nên tự đặt thời điểm UTC giống default của DB.
    async updateCategory(categoryId, input) {
      // Chỉ lấy các trường thật sự được truyền (khác undefined) để hỗ trợ PATCH một phần.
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
