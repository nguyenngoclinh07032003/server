// Router: tạo nhóm tuyến Express cho phân hệ danh mục dịch vụ.
import { Router } from 'express';
// authenticate: bắt buộc đăng nhập; authenticateOptional: nếu có token thì gắn req.auth, không có vẫn cho xem công khai.
import { authenticate, authenticateOptional } from '../../shared/middlewares/authenticate.js';
// requirePermission: middleware kiểm tra quyền RBAC (category.manage).
import { requirePermission } from '../../shared/middlewares/authorize.js';
// PERMISSIONS: hằng số mã quyền chuẩn của hệ thống.
import { PERMISSIONS } from '../../shared/constants/permissions.js';
// createServiceCategoryController: tầng nhận HTTP request và gọi service danh mục.
import { createServiceCategoryController } from './service-category.controller.js';

// /service-categories: xem công khai (người có category.read hoặc category.manage thấy cả danh mục đã ẩn); tạo/sửa/bật tắt cần category.manage.
export function createServiceCategoryRoutes(service, sessionService) {
  const router = Router();
  // controller: đối tượng chứa các handler list, detail, create, update, updateStatus.
  const controller = createServiceCategoryController(service);
  // viewer: middleware xác thực tùy chọn cho GET (khách vãng lai vẫn xem được danh mục đang bật).
  const viewer = authenticateOptional(sessionService);
  // manage: chuỗi middleware bắt buộc đăng nhập + có quyền CATEGORY_MANAGE cho thao tác ghi.
  const manage = [authenticate(sessionService), requirePermission(PERMISSIONS.CATEGORY_MANAGE)];

  // Gắn các endpoint đọc công khai/có phân quyền và ghi quản trị.
  router.get('/', viewer, controller.list);
  router.get('/:id', viewer, controller.detail);
  router.post('/', ...manage, controller.create);
  router.patch('/:id', ...manage, controller.update);
  router.patch('/:id/status', ...manage, controller.updateStatus);

  return router;
}
