import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { withTransaction } from '../../db/transaction.js';
import { createServiceCatalogRepository } from './service-catalog.repository.js';
import {
  toAdminService,
  toAdminServiceListItem,
  toPublicService,
  toPublicServiceListItem,
} from './service-catalog.mapper.js';
import {
  serviceIdParamSchema,
  serviceListQuerySchema,
  createServiceSchema,
  updateServiceSchema,
  serviceStatusSchema,
} from './service-catalog.validator.js';

const log = logger.child('ServiceCatalog');

function parseServiceId(serviceId) {
  const parsed = serviceIdParamSchema.safeParse({ id: serviceId });
  if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID dịch vụ không hợp lệ.');
  return parsed.data.id;
}

// Quản trị danh mục dịch vụ (ADMIN): tạo, sửa, bật/tắt; không xóa cứng.
export function createServiceCatalogService({
  transaction = withTransaction,
  repository = createServiceCatalogRepository,
} = {}) {
  // Khóa danh mục; requireActive dùng khi tạo, chuyển danh mục hoặc bật lại dịch vụ.
  async function lockCategory(services, categoryId, { requireActive }) {
    const category = await services.findCategoryById(categoryId, { forUpdate: true });
    if (!category) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Không tìm thấy danh mục dịch vụ.');
    if (requireActive && !category.is_active)
      throw new AppError(409, 'CATEGORY_INACTIVE', 'Danh mục dịch vụ đang bị tắt.');
    return category;
  }

  async function ensureUniqueName(services, categoryId, serviceName, excludeServiceId) {
    if (await services.existsServiceName(categoryId, serviceName, excludeServiceId))
      throw new AppError(409, 'SERVICE_NAME_CONFLICT', 'Tên dịch vụ đã tồn tại trong danh mục này.');
  }

  // Ràng buộc UNIQUE (category_id, service_name) ở DB là lớp chặn cuối khi kiểm tra ở service bị vượt qua.
  async function withNameConflict(work) {
    try {
      return await work();
    } catch (error) {
      if (error.name === 'SequelizeUniqueConstraintError' || error.code === '23505')
        throw new AppError(409, 'SERVICE_NAME_CONFLICT', 'Tên dịch vụ đã tồn tại trong danh mục này.');
      throw error;
    }
  }

  return {
      // Guest/Customer xem trước khi đặt lịch; tắt danh mục là ẩn toàn bộ dịch vụ của nó.
      async listPublicServices() {
        const rows = await repository().listPublicServices();
        return { items: rows.map(toPublicServiceListItem) };
      },

      // Dịch vụ bị tắt hoặc thuộc danh mục bị tắt trả 404 như không tồn tại.
      async getPublicServiceDetail(serviceId) {
        const id = parseServiceId(serviceId);
        const row = await repository().findPublicServiceById(id);
        if (!row) throw new AppError(404, 'SERVICE_NOT_FOUND', 'Không tìm thấy dịch vụ.');
        return { service: toPublicService(row) };
      },

      async listServices(query = {}) {
        const filters = parseOrThrow(serviceListQuerySchema, query, 'Dữ liệu không hợp lệ.', 'query');
        const result = await repository().listServices(filters);
        const total = Number(result.total);
        return {
          items: result.items.map(toAdminServiceListItem),
          pagination: {
            page: filters.page,
            limit: filters.limit,
            total,
            totalPages: Math.ceil(total / filters.limit),
          },
        };
      },

      async getServiceDetail(serviceId) {
        const id = parseServiceId(serviceId);
        const row = await repository().findServiceById(id);
        if (!row) throw new AppError(404, 'SERVICE_NOT_FOUND', 'Không tìm thấy dịch vụ.');
        return { service: toAdminService(row) };
      },

      async createService(input) {
        const data = parseOrThrow(createServiceSchema, input, 'Dữ liệu dịch vụ không hợp lệ.', 'body');
        const result = await withNameConflict(() =>
          transaction(async (client) => {
            const services = repository(client);
            await lockCategory(services, data.category_id, { requireActive: true });
            await ensureUniqueName(services, data.category_id, data.service_name);
            const serviceId = await services.insertService(data);
            return { service: toAdminService(await services.findServiceById(serviceId)) };
          }),
        );
        log.operation('CREATE', 'service', { serviceId: result.service?.service_id, categoryId: result.service?.category_id });
        return result;
      },

      // Cập nhật một phần; chỉ sửa bảng service nên giá đã chốt trong yêu cầu/báo giá cũ giữ nguyên.
      async updateService(serviceId, input) {
        const id = parseServiceId(serviceId);
        const data = parseOrThrow(updateServiceSchema, input, 'Dữ liệu dịch vụ không hợp lệ.', 'body');
        const result = await withNameConflict(() =>
          transaction(async (client) => {
            const services = repository(client);
            const current = await services.findServiceById(id, { forUpdate: true });
            if (!current) throw new AppError(404, 'SERVICE_NOT_FOUND', 'Không tìm thấy dịch vụ.');
            const categoryId = data.category_id ?? String(current.category_id);
            const categoryChanged = categoryId !== String(current.category_id);
            const reactivating = data.is_active === true && !current.is_active;
            await lockCategory(services, categoryId, { requireActive: categoryChanged || reactivating });
            if (data.service_name !== undefined || categoryChanged)
              await ensureUniqueName(services, categoryId, data.service_name ?? current.service_name, id);
            await services.updateService(id, data);
            return { service: toAdminService(await services.findServiceById(id)) };
          }),
        );
        log.operation('UPDATE', 'service', { serviceId: id });
        return result;
      },

      async updateServiceStatus(serviceId, input) {
        const id = parseServiceId(serviceId);
        const { is_active } = parseOrThrow(serviceStatusSchema, input, 'Trạng thái không hợp lệ.', 'body');
        const result = await transaction(async (client) => {
          const services = repository(client);
          const current = await services.findServiceById(id, { forUpdate: true });
          if (!current) throw new AppError(404, 'SERVICE_NOT_FOUND', 'Không tìm thấy dịch vụ.');
          if (is_active && !current.is_active)
            await lockCategory(services, String(current.category_id), { requireActive: true });
          await services.updateService(id, { is_active });
          return { service: toAdminService(await services.findServiceById(id)) };
        });
        log.operation('UPDATE', 'service', { action: is_active ? 'activate' : 'deactivate', serviceId: id });
        return result;
      },
    };
}
