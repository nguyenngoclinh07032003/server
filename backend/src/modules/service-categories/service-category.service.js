// logger: ghi nhật ký thao tác tạo/sửa/bật tắt danh mục.
import { logger } from '../../shared/utils/logger.js';
// AppError: ném lỗi nghiệp vụ 404/409 chuẩn hóa.
import { AppError } from '../../shared/utils/app-error.js';
// parseOrThrow: kiểm tra Zod schema cho params, query và body.
import { parseOrThrow } from '../../shared/utils/validation.js';
// withTransaction: bọc thao tác ghi trong transaction ACID.
import { withTransaction } from '../../db/transaction.js';
// createServiceCategoryRepository: tầng truy vấn PostgreSQL cho bảng service_category.
import { createServiceCategoryRepository } from './service-category.repository.js';
// Các hàm mapper lọc trường công khai trước khi trả JSON.
import { toCategory, toCategoryDetail, toCategoryListItem } from './service-category.mapper.js';
// Các Zod schema kiểm tra đầu vào cho từng endpoint danh mục.
import {
  categoryIdParamSchema,
  categoryListQuerySchema,
  createCategorySchema,
  updateCategorySchema,
  categoryStatusSchema,
} from './service-category.validator.js';

// log: logger con gắn nhãn 'ServiceCategory'.
const log = logger.child('ServiceCategory');

// parseCategoryId: kiểm tra categoryId trên URL phải là số nguyên dương hợp lệ.
function parseCategoryId(categoryId) {
  const { id } = parseOrThrow(categoryIdParamSchema, { id: categoryId }, 'Invalid category ID.', 'id');
  return id;
}

// Hàm tạo nhanh lỗi 404 (không tìm thấy) và 409 (trùng tên danh mục).
const notFound = () => new AppError(404, 'CATEGORY_NOT_FOUND', 'Service category not found.');
const nameConflict = () => new AppError(409, 'CATEGORY_NAME_CONFLICT', 'A category with this name already exists.');

// Ràng buộc UNIQUE(category_name) ở DB là lớp chặn cuối khi hai request cùng tạo/sửa trùng tên.
async function withNameConflict(work) {
  try {
    const result = await work();
    return result;
  } catch (error) {
    // Mã PostgreSQL 23505 = unique_violation -> chuyển thành 409 CATEGORY_NAME_CONFLICT thân thiện.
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
  // ensureUniqueName: kiểm tra trùng tên trước khi ghi để báo lỗi sớm 409.
  async function ensureUniqueName(categories, categoryName, excludeCategoryId) {
    if (await categories.existsCategoryName(categoryName, excludeCategoryId)) throw nameConflict();
  }

  // Khóa dòng danh mục để tuần tự hóa với tạo/chuyển dịch vụ và gán chuyên môn đang đọc cùng danh mục.
  async function lockExisting(categories, id) {
    const current = await categories.findCategoryById(id, { forUpdate: true });
    if (!current) throw notFound();
    return current;
  }

  // readCategory: đọc lại bản ghi mới nhất sau khi ghi và đổi qua mapper toCategory.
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

      // createCategory: validate body -> kiểm tra trùng tên -> insert trong transaction -> ghi log thao tác.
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

      // updateCategory: khóa dòng danh mục -> kiểm tra trùng tên (nếu có đổi tên) -> cập nhật -> trả bản ghi mới.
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

      // updateCategoryStatus: khóa dòng danh mục và đổi cờ is_active (bật/ẩn) trong transaction.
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
