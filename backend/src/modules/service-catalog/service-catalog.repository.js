import { Op, Transaction, fn, col, literal, where } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';
import { likePattern } from '../../shared/utils/sql-like.js';

// serviceFields: danh sách trắng các cột của bảng hrmss.service được phép INSERT/UPDATE.
const serviceFields = ['category_id', 'service_name', 'description', 'base_price', 'is_active', 'warranty_days'];

// Truy vấn bảng service/service_category bằng Sequelize; không xóa cứng, chỉ đổi is_active.
export function createServiceCatalogRepository(context) {
  const { models, options, database } = ormContext(context);
  const {
    service: Service, service_category: Category, service_image: Image, service_procedure_step: ProcedureTemplate,
  } = models;
  const services = createBaseRepository(context, { model: 'service', idColumn: 'service_id' });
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
        attributes: ['service_id', 'category_id', 'service_name', 'base_price', 'warranty_days'],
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

    // Danh sách quản trị (kể cả dịch vụ đã ẩn) có phân trang, lọc danh mục / trạng thái, tìm theo tên / mô tả.
    async listServices({ page, limit, search, category_id, is_active }) {
      const filter = {};
      if (category_id) filter.category_id = category_id;
      if (is_active !== undefined) filter.is_active = is_active;
      if (search) {
        const pattern = likePattern(search);
        filter[Op.or] = ['service_name', 'description'].map((column) => ({ [column]: { [Op.iLike]: pattern } }));
      }
      const result = await services.findPage({
        attributes: ['service_id', 'service_name', 'base_price', 'is_active', 'warranty_days', 'updated_at'],
        where: filter,
        include: [includeCategory],
        order: [['service_id', 'DESC']],
        page, limit, raw: true, nest: true,
      });
      return { items: result.rows, total: result.count };
    },

    // Một dịch vụ kèm danh mục (kể cả đã ẩn); forUpdate cần transaction. Không có -> null.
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
      return services.exists({
        category_id: categoryId,
        ...(excludeServiceId ? { service_id: { [Op.ne]: excludeServiceId } } : {}),
        [Op.and]: [where(fn('lower', fn('btrim', col('service_name'))), fn('lower', serviceName.trim()))],
      });
    },

    // Thêm dịch vụ (chỉ các cột trong serviceFields), trả ID dạng chuỗi.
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

    // Export: toàn bộ dịch vụ (kể cả đã ẩn) kèm danh mục, theo thứ tự ID.
    listAllServices() {
      return Service.findAll({
        ...options,
        attributes: ['service_id', 'category_id', 'service_name', 'description', 'base_price', 'warranty_days', 'is_active'],
        include: [includeCategory],
        order: [['service_id', 'ASC']],
        raw: true,
        nest: true,
      });
    },

    // Các bước quy trình mẫu của dịch vụ, theo số thứ tự bước.
    listProcedureSteps(serviceId) {
      return ProcedureTemplate.findAll({ ...options, where: { service_id: serviceId }, order: [['step_no', 'ASC']], raw: true });
    },

    // Thay toàn bộ quy trình mẫu: xóa các bước cũ rồi chèn lại (gọi trong transaction đã khóa dịch vụ).
    // Đơn đã đặt giữ bản chụp riêng (request_procedure_step) nên không bị ảnh hưởng.
    async replaceProcedureSteps(serviceId, steps) {
      await ProcedureTemplate.destroy({ ...options, where: { service_id: serviceId } });
      if (steps.length > 0) {
        await ProcedureTemplate.bulkCreate(steps.map((step) => ({ ...step, service_id: serviceId })), {
          ...options, fields: ['service_id', 'step_no', 'title', 'items', 'require_photo', 'is_required'],
        });
      }
    },

    // Ảnh của một hoặc nhiều dịch vụ, theo thứ tự hiển thị trong gallery.
    listImages(serviceIds) {
      return Image.findAll({
        ...options,
        where: { service_id: { [Op.in]: [].concat(serviceIds) } },
        order: [['service_id', 'ASC'], ['sort_order', 'ASC'], ['image_id', 'ASC']],
        raw: true,
      });
    },

    // Một ảnh, phải thuộc đúng dịch vụ; không có -> null.
    findImage(serviceId, imageId) {
      return Image.findOne({ ...options, where: { service_id: serviceId, image_id: imageId }, raw: true });
    },

    // Thêm nhiều ảnh, trả về các dòng vừa tạo.
    async insertImages(rows) {
      const created = await Image.bulkCreate(rows, { ...options, returning: true });
      return created.map((row) => row.get({ plain: true }));
    },

    // Bỏ ảnh đại diện hiện tại trước khi đặt ảnh khác (unique index uq_service_image_primary).
    async clearPrimaryImage(serviceId) {
      await Image.update({ is_primary: false }, { ...options, where: { service_id: serviceId, is_primary: true } });
    },

    // Cập nhật các cột được truyền vào của một ảnh.
    async updateImage(imageId, fields) {
      await Image.update(fields, { ...options, where: { image_id: imageId }, fields: Object.keys(fields) });
    },

    // Xóa dòng ảnh trong DB (file trên storage do service xử lý).
    async deleteImage(imageId) {
      await Image.destroy({ ...options, where: { image_id: imageId } });
    },

    // Màn chi tiết: số đơn (không tính đơn đã hủy) có dịch vụ này, và đánh giá của các đơn đó.
    // Đánh giá gắn với cả đơn, nên đơn nhiều dịch vụ được tính cho từng dịch vụ trong đơn.
    async getServiceStats(serviceId) {
      const [rows] = await database.query(
        `WITH orders AS (
           SELECT DISTINCT srs.request_id
           FROM hrmss.service_request_service srs
           JOIN hrmss.service_request sr ON sr.request_id = srs.request_id
           WHERE srs.service_id = :serviceId AND sr.request_status NOT LIKE 'CANCELLED%'
         )
         SELECT (SELECT count(*) FROM orders) AS booking_count,
                round(avg(cr.rating)::numeric, 1) AS rating_average,
                count(cr.review_id) AS rating_count
         FROM hrmss.customer_review cr
         WHERE cr.request_id IN (SELECT request_id FROM orders)`,
        { ...options, replacements: { serviceId } },
      );
      return rows[0];
    },
  };
}
