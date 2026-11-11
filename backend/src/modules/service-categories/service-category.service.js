import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { withTransaction } from '../../db/transaction.js';
import { createServiceCategoryRepository } from './service-category.repository.js';
import { toCategory, toCategoryDetail, toCategoryListItem } from './service-category.mapper.js';
import {
  categoryIdParamSchema,
  categoryListQuerySchema,
  createCategorySchema,
  updateCategorySchema,
  categoryStatusSchema,
} from './service-category.validator.js';

const log = logger.child('ServiceCategory');

function parseCategoryId(categoryId) {
  const { id } = parseOrThrow(categoryIdParamSchema, { id: categoryId }, 'Invalid category ID.', 'id');
  return id;
}

const notFound = () => new AppError(404, 'CATEGORY_NOT_FOUND', 'Service category not found.');
const nameConflict = () => new AppError(409, 'CATEGORY_NAME_CONFLICT', 'A category with this name already exists.');

// Ràng buộc UNIQUE(category_name) ở DB là lớp chặn cuối khi hai request cùng tạo/sửa trùng tên.
async function withNameConflict(work) {
  try {
    const result = await work();
    return result;
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError' || error.code === '23505') throw nameConflict();
    throw error;
  }
}

// Quản trị danh mục dịch vụ (ADMIN, MANAGER): tạo, sửa, bật/tắt; không xóa cứng.
// Tắt danh mục ẩn dịch vụ của nó khỏi API công khai nhưng không đổi is_active của từng dịch vụ
// và giữ nguyên chuyên môn thợ đã gán.
export function createServiceCategoryService({
  transaction = withTransaction,
  repository = createServiceCategoryRepository,
} = {}) {
  async function ensureUniqueName(categories, categoryName, excludeCategoryId) {
    if (await categories.existsCategoryName(categoryName, excludeCategoryId)) throw nameConflict();
  }

  // Khóa dòng danh mục để tuần tự hóa với tạo/chuyển dịch vụ và gán chuyên môn đang đọc cùng danh mục.
  async function lockExisting(categories, id) {
    const current = await categories.findCategoryById(id, { forUpdate: true });
    if (!current) throw notFound();
    return current;
  }

  async function readCategory(categories, id) {
    const row = await categories.findCategoryById(id);
    return { category: toCategory(row) };
  }

  return {
      // includeHidden = false (khách/nhân viên không có category.manage): chỉ trả danh mục đang bật.
      async listCategories(query = {}, { includeHidden = true } = {}) {
        const filters = parseOrThrow(categoryListQuerySchema, query, 'Invalid data.', 'query');
        if (!includeHidden) filters.is_active = true;
        const result = await repository().listCategories(filters);
        const total = Number(result.total);
        return {
          items: result.items.map(toCategoryListItem),
          pagination: { page: filters.page, limit: filters.limit, total, totalPages: Math.ceil(total / filters.limit) },
        };
      },

      // Danh mục đã ẩn trả 404 như không tồn tại với người không được xem.
      // Kèm dịch vụ của danh mục: người không có category.manage chỉ thấy dịch vụ đang bật.
      async getCategoryDetail(categoryId, { includeHidden = true } = {}) {
        const id = parseCategoryId(categoryId);
        const categories = repository();
        const row = await categories.findCategoryById(id);
        if (!row || (!includeHidden && !row.is_active)) throw notFound();
        const services = await categories.listServicesByCategory(id, { activeOnly: !includeHidden });
        return { category: toCategoryDetail(row, services) };
      },

      async createCategory(input) {
        const data = parseOrThrow(createCategorySchema, input, 'Invalid category data.', 'body');
        const result = await withNameConflict(() =>
          transaction(async (client) => {
            const categories = repository(client);
            await ensureUniqueName(categories, data.category_name);
            const categoryId = await categories.insertCategory(data);
            const result = await readCategory(categories, categoryId);
            return result;
          }),
        );
        log.operation('CREATE', 'service_category', { categoryId: result.category?.category_id });
        return result;
      },

      async updateCategory(categoryId, input) {
        const id = parseCategoryId(categoryId);
        const data = parseOrThrow(updateCategorySchema, input, 'Invalid category data.', 'body');
        const result = await withNameConflict(() =>
          transaction(async (client) => {
            const categories = repository(client);
            await lockExisting(categories, id);
            if (data.category_name !== undefined) await ensureUniqueName(categories, data.category_name, id);
            await categories.updateCategory(id, data);
            const result = await readCategory(categories, id);
            return result;
          }),
        );
        log.operation('UPDATE', 'service_category', { categoryId: id });
        return result;
      },

      async updateCategoryStatus(categoryId, input) {
        const id = parseCategoryId(categoryId);
        const { is_active } = parseOrThrow(categoryStatusSchema, input, 'Invalid status.', 'body');
        const result = await transaction(async (client) => {
          const categories = repository(client);
          await lockExisting(categories, id);
          await categories.updateCategory(id, { is_active });
          const result = await readCategory(categories, id);
          return result;
        });
        log.operation('UPDATE', 'service_category', { action: is_active ? 'activate' : 'deactivate', categoryId: id });
        return result;
      },
    };
}
