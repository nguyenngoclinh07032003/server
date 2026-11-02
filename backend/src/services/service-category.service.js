import { createServiceCategoryRepository } from '../repositories/service-category.repository.js';
import {
  ResourceNotFoundException,
  DuplicateResourceException,
  BadRequestException,
} from '../common/exceptions/index.js';

export function formatCategory(c) {
  if (!c) return null;
  return {
    category_id: String(c.category_id),
    category_name: c.category_name,
    description: c.description || null,
    is_active: Boolean(c.is_active),
    created_at: c.created_at instanceof Date ? c.created_at.toISOString() : String(c.created_at),
    updated_at: c.updated_at instanceof Date ? c.updated_at.toISOString() : String(c.updated_at),
  };
}

export function createServiceCategoryService(repository = createServiceCategoryRepository()) {
  return {
    /**
     * Lấy danh sách danh mục có phân trang, tìm kiếm và lọc trạng thái.
     */
    async listCategories(query = {}) {
      const page = Math.max(1, parseInt(query.page, 10) || 1);
      const limit = Math.max(1, Math.min(100, parseInt(query.limit, 10) || 20));
      const search = query.search ? String(query.search).trim() : undefined;

      let is_active;
      if (query.is_active !== undefined) {
        if (query.is_active === 'true' || query.is_active === true || query.is_active === '1' || query.is_active === 1) {
          is_active = true;
        } else if (query.is_active === 'false' || query.is_active === false || query.is_active === '0' || query.is_active === 0) {
          is_active = false;
        }
      }

      const result = await repository.listCategories({ page, limit, search, is_active });

      return {
        items: result.items.map(formatCategory),
        pagination: {
          page: result.page,
          limit: result.limit,
          total: result.total,
          totalPages: result.totalPages,
        },
      };
    },

    /**
     * Xem chi tiết một danh mục theo ID.
     */
    async getCategoryDetail(id) {
      if (!id || isNaN(Number(id))) {
        throw new BadRequestException('ID danh mục không hợp lệ.');
      }
      const category = await repository.findCategoryById(Number(id));
      if (!category) {
        throw new ResourceNotFoundException('Danh mục dịch vụ', id);
      }
      return formatCategory(category);
    },

    /**
     * Tạo mới danh mục dịch vụ (mặc định is_active: true).
     */
    async createCategory(payload = {}) {
      const name = payload.category_name ? String(payload.category_name).trim() : '';
      if (!name) {
        throw new BadRequestException('Tên danh mục không được để trống.');
      }

      // Kiểm tra trùng tên danh mục
      const existing = await repository.findCategoryByName(name);
      if (existing) {
        throw new DuplicateResourceException('Danh mục dịch vụ', ['category_name']);
      }

      const created = await repository.createCategory({
        category_name: name,
        description: payload.description ? String(payload.description).trim() : null,
        is_active: payload.is_active !== undefined ? Boolean(payload.is_active) : true,
      });

      return formatCategory(created);
    },

    /**
     * Cập nhật thông tin danh mục (chỉ sửa các trường được gửi).
     */
    async updateCategory(id, payload = {}) {
      if (!id || isNaN(Number(id))) {
        throw new BadRequestException('ID danh mục không hợp lệ.');
      }

      const category = await repository.findCategoryById(Number(id));
      if (!category) {
        throw new ResourceNotFoundException('Danh mục dịch vụ', id);
      }

      const updateData = {};

      if (payload.category_name !== undefined) {
        const name = String(payload.category_name).trim();
        if (!name) {
          throw new BadRequestException('Tên danh mục không được để trống.');
        }

        // Kiểm tra trùng tên với danh mục khác
        const duplicate = await repository.findCategoryByName(name, Number(id));
        if (duplicate) {
          throw new DuplicateResourceException('Danh mục dịch vụ', ['category_name']);
        }
        updateData.category_name = name;
      }

      if (payload.description !== undefined) {
        updateData.description = payload.description ? String(payload.description).trim() : null;
      }

      const updated = await repository.updateCategory(Number(id), updateData);
      return formatCategory(updated);
    },

    /**
     * Bật/tắt trạng thái danh mục.
     */
    async updateCategoryStatus(id, isActive) {
      if (!id || isNaN(Number(id))) {
        throw new BadRequestException('ID danh mục không hợp lệ.');
      }
      if (typeof isActive !== 'boolean') {
        throw new BadRequestException('Trường is_active phải là kiểu boolean (true/false).');
      }

      const category = await repository.findCategoryById(Number(id));
      if (!category) {
        throw new ResourceNotFoundException('Danh mục dịch vụ', id);
      }

      const updated = await repository.updateCategoryStatus(Number(id), isActive);
      return formatCategory(updated);
    },
  };
}

