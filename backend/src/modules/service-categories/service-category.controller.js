import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Điều phối các thao tác quản trị danh mục dịch vụ từ HTTP sang service.
export function createServiceCategoryController(service) {
  return {
    list: asyncHandler(async (req, res) => {
      const result = await service.listCategories(req.query);
      return success(res, { code: 'CATEGORIES_RETRIEVED', message: 'Đã tải danh sách danh mục.', data: result });
    }),

    detail: asyncHandler(async (req, res) => {
      const result = await service.getCategoryDetail(req.params.id);
      return success(res, { code: 'CATEGORY_DETAIL_RETRIEVED', message: 'Đã tải thông tin danh mục.', data: result });
    }),

    create: asyncHandler(async (req, res) => {
      const result = await service.createCategory(req.body);
      return success(res, { status: 201, code: 'CATEGORY_CREATED', message: 'Đã tạo danh mục.', data: result });
    }),

    update: asyncHandler(async (req, res) => {
      const result = await service.updateCategory(req.params.id, req.body);
      return success(res, { code: 'CATEGORY_UPDATED', message: 'Đã cập nhật danh mục.', data: result });
    }),

    updateStatus: asyncHandler(async (req, res) => {
      const result = await service.updateCategoryStatus(req.params.id, req.body);
      return success(res, {
        code: 'CATEGORY_STATUS_UPDATED',
        message: 'Đã cập nhật trạng thái danh mục.',
        data: result,
      });
    }),
  };
}
