// asyncHandler: bọc handler async để tự chuyển lỗi sang middleware errorHandler.
import { asyncHandler } from '../../shared/utils/async-handler.js';
// success: chuẩn hóa JSON trả về thành công cho client.
import { success } from '../../shared/utils/response.js';
// hasPermission: kiểm tra req.auth hiện tại có nằm trong danh sách quyền cho trước không.
import { hasPermission } from '../../shared/middlewares/authorize.js';
// PERMISSIONS: mã quyền CATEGORY_READ và CATEGORY_MANAGE.
import { PERMISSIONS } from '../../shared/constants/permissions.js';

// Điều phối các thao tác danh mục dịch vụ từ HTTP sang service.
export function createServiceCategoryController(service) {
  // Chỉ người có category.read hoặc category.manage mới thấy danh mục đã ẩn (truyền { includeHidden } xuống service).
  const visibility = (req) => ({ includeHidden: hasPermission(req, PERMISSIONS.CATEGORY_READ, PERMISSIONS.CATEGORY_MANAGE) });

  return {
    // GET /service-categories: lấy req.query (page, limit, search, is_active) + quyền xem danh mục ẩn.
    list: asyncHandler(async (req, res) => {
      const result = await service.listCategories(req.query, visibility(req));
      return success(res, { code: 'CATEGORIES_RETRIEVED', message: 'Categories retrieved.', data: result });
    }),

    // GET /service-categories/:id: lấy req.params.id và trả chi tiết danh mục kèm danh sách dịch vụ con.
    detail: asyncHandler(async (req, res) => {
      const result = await service.getCategoryDetail(req.params.id, visibility(req));
      return success(res, { code: 'CATEGORY_DETAIL_RETRIEVED', message: 'Category details retrieved.', data: result });
    }),

    // POST /service-categories: tạo danh mục mới từ req.body, trả mã HTTP 201.
    create: asyncHandler(async (req, res) => {
      const result = await service.createCategory(req.body);
      return success(res, { status: 201, code: 'CATEGORY_CREATED', message: 'Category created.', data: result });
    }),

    // PATCH /service-categories/:id: cập nhật một phần thông tin danh mục theo req.params.id và req.body.
    update: asyncHandler(async (req, res) => {
      const result = await service.updateCategory(req.params.id, req.body);
      return success(res, { code: 'CATEGORY_UPDATED', message: 'Category updated.', data: result });
    }),

    // PATCH /service-categories/:id/status: bật/tắt is_active của danh mục (xóa mềm, không xóa cứng).
    updateStatus: asyncHandler(async (req, res) => {
      const result = await service.updateCategoryStatus(req.params.id, req.body);
      return success(res, {
        code: 'CATEGORY_STATUS_UPDATED',
        message: 'Category status updated.',
        data: result,
      });
    }),
  };
}
