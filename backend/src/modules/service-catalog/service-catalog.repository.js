import { Op, Transaction, fn, col, literal, where } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

const serviceFields = ['category_id', 'service_name', 'description', 'base_price', 'is_active'];

// Truy vấn bảng service/service_category bằng Sequelize; không xóa cứng, chỉ đổi is_active.
export function createServiceCatalogRepository(context) {
  const { models, options } = ormContext(context);
  const { service: Service, service_category: Category } = models;
  const includeCategory = {
    model: Category, as: 'category', attributes: ['category_id', 'category_name', 'is_active'], required: true,
  };
  // Khóa dòng chỉ có nghĩa trong transaction; NO KEY UPDATE không chặn khóa FK của bảng khác.
  const lockOf = (forUpdate, of) => {
    if (!forUpdate) return {};
    if (!options.transaction) throw new TypeError('Transaction required for row lock');
    return { lock: { level: Transaction.LOCK.NO_KEY_UPDATE, of } };
  };
  const includeActiveCategory = {
    model: Category, as: 'category', attributes: ['category_name', 'description', 'type_icon', 'icon', 'color_icon'],
    where: { is_active: true }, required: true,
  };
  return {
    // Danh sách công khai: chỉ dịch vụ đang bật thuộc danh mục đang bật.
    listPublicServices() {
      return Service.findAll({
        ...options,
        attributes: ['service_id', 'category_id', 'service_name', 'base_price'],
        where: { is_active: true },
        include: [{ ...includeActiveCategory, attributes: ['category_name', 'type_icon', 'icon', 'color_icon'] }],
        order: [['category_id', 'ASC'], ['service_id', 'ASC']],
        raw: true,
        nest: true,
      });
    },

    // Chi tiết công khai: cùng điều kiện với danh sách công khai.
    findPublicServiceById(serviceId) {
      return Service.findOne({
        ...options,
        where: { service_id: serviceId, is_active: true },
        include: [includeActiveCategory],
        raw: true,
        nest: true,
      });
    },

    async listServices({ page, limit, search, category_id, is_active }) {
      const filter = {};
      if (category_id) filter.category_id = category_id;
      if (is_active !== undefined) filter.is_active = is_active;
      if (search) {
        const pattern = '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
        filter[Op.or] = ['service_name', 'description'].map((column) => ({ [column]: { [Op.iLike]: pattern } }));
      }
      const result = await Service.findAndCountAll({
        ...options,
        attributes: ['service_id', 'service_name', 'base_price', 'is_active', 'updated_at'],
        where: filter,
        include: [includeCategory],
        order: [['service_id', 'DESC']],
        limit,
        offset: (page - 1) * limit,
        raw: true,
        nest: true,
      });
      return { items: result.rows, total: result.count };
    },

    findServiceById(serviceId, { forUpdate = false } = {}) {
      return Service.findOne({
        ...options,
        where: { service_id: serviceId },
        include: [includeCategory],
        ...lockOf(forUpdate, Service),
        raw: true,
        nest: true,
      });
    },

    // Khóa danh mục để tuần tự hóa kiểm tra trùng tên và việc bật/tắt danh mục song song.
    findCategoryById(categoryId, { forUpdate = false } = {}) {
      return Category.findOne({
        ...options,
        where: { category_id: categoryId },
        attributes: ['category_id', 'category_name', 'is_active'],
        ...lockOf(forUpdate, Category),
        raw: true,
      });
    },

    // So sánh tên không phân biệt hoa thường và bỏ khoảng trắng hai đầu, trong cùng danh mục.
    async existsServiceName(categoryId, serviceName, excludeServiceId = null) {
      const count = await Service.count({
        ...options,
        where: {
          category_id: categoryId,
          ...(excludeServiceId ? { service_id: { [Op.ne]: excludeServiceId } } : {}),
          [Op.and]: [where(fn('lower', fn('btrim', col('service_name'))), fn('lower', serviceName.trim()))],
        },
      });
      return count > 0;
    },

    async insertService(input) {
      const created = await Service.create(
        Object.fromEntries(serviceFields.map((column) => [column, input[column]])),
        { ...options, fields: serviceFields },
      );
      return String(created.service_id);
    },

    // Chỉ cập nhật cột được gửi lên của bảng service; giá đã lưu ở yêu cầu/báo giá không bị đụng tới.
    // Bảng service không có trigger updated_at nên tự đặt thời điểm UTC giống default của DB.
    async updateService(serviceId, input) {
      const fields = serviceFields.filter((column) => input[column] !== undefined);
      if (fields.length === 0) return;
      await Service.update(
        {
          ...Object.fromEntries(fields.map((column) => [column, input[column]])),
          updated_at: literal("statement_timestamp() AT TIME ZONE 'UTC'"),
        },
        { ...options, where: { service_id: serviceId }, fields: [...fields, 'updated_at'] },
      );
    },
  };
}
