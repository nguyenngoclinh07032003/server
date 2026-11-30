import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { hasPermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';

// Điều phối các thao tác danh mục dịch vụ từ HTTP sang service.
export function createServiceCategoryController(service) {
  const visibility = (req) => ({ includeHidden: hasPermission(req, PERMISSIONS.CATEGORY_READ, PERMISSIONS.CATEGORY_MANAGE) });

  return {
    // GET /: danh sách danh mục có phân trang.
    list: asyncHandler(async (req, res) => {
      const result = await service.listCategories(req.query, visibility(req));
      return success(res, { code: 'CATEGORIES_RETRIEVED', message: 'Đã lấy danh sách danh mục.', data: result });
    }),

    // GET /:id: chi tiết danh mục kèm dịch vụ.
    detail: asyncHandler(async (req, res) => {
      const result = await service.getCategoryDetail(req.params.id, visibility(req));
      return success(res, { code: 'CATEGORY_DETAIL_RETRIEVED', message: 'Đã lấy chi tiết danh mục.', data: result });
    }),

    // POST /: tạo danh mục.
    create: asyncHandler(async (req, res) => {
      const result = await service.createCategory(req.body);
      return success(res, { status: 201, code: 'CATEGORY_CREATED', message: 'Đã tạo danh mục.', data: result });
    }),

    // PATCH /:id: sửa một phần thông tin danh mục.
    update: asyncHandler(async (req, res) => {
      const result = await service.updateCategory(req.params.id, req.body);
      return success(res, { code: 'CATEGORY_UPDATED', message: 'Đã cập nhật danh mục.', data: result });
    }),

    // PATCH /:id/status: bật/tắt danh mục.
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
