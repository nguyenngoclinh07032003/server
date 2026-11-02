import { asyncHandler } from '../utils/async-handler.js';
import { success } from '../utils/response.js';

export function createServiceCategoryController(service) {
  return {
    list: asyncHandler(async (req, res) => {
      const result = await service.listCategories(req.query);
      return success(res, {
        code: 'SERVICE_CATEGORIES_RETRIEVED',
        message: 'Thành công.',
        data: result,
      });
    }),

    detail: asyncHandler(async (req, res) => {
      const category = await service.getCategoryDetail(req.params.id);
      return success(res, {
        code: 'SERVICE_CATEGORY_RETRIEVED',
        message: 'Thành công.',
        data: { category },
      });
    }),

    create: asyncHandler(async (req, res) => {
      const category = await service.createCategory(req.body);
      return success(res, {
        status: 201,
        code: 'SERVICE_CATEGORY_CREATED',
        message: 'Tạo danh mục dịch vụ thành công.',
        data: { category },
      });
    }),

    update: asyncHandler(async (req, res) => {
      const category = await service.updateCategory(req.params.id, req.body);
      return success(res, {
        code: 'SERVICE_CATEGORY_UPDATED',
        message: 'Cập nhật danh mục dịch vụ thành công.',
        data: { category },
      });
    }),

    updateStatus: asyncHandler(async (req, res) => {
      const category = await service.updateCategoryStatus(req.params.id, req.body?.is_active);
      return success(res, {
        code: 'SERVICE_CATEGORY_STATUS_UPDATED',
        message: 'Cập nhật trạng thái danh mục thành công.',
        data: { category },
      });
    }),
  };
}

