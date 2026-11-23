// Router: tạo nhóm tuyến Express cho danh mục dịch vụ (/services).
import { Router } from 'express';
// authenticate: bắt buộc đăng nhập; authenticateOptional: cho phép khách chưa đăng nhập vẫn xem được dịch vụ công khai.
import { authenticate, authenticateOptional } from '../../shared/middlewares/authenticate.js';
// requireAnyPermission / requirePermission: kiểm tra quyền RBAC (service.read, service.manage).
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
// multipartFiles / optionalMultipartJson: middleware đọc file ảnh hoặc Excel qua Multer.
import { multipartFiles, optionalMultipartJson } from '../../shared/middlewares/multipart-upload.js';
// PERMISSIONS: hằng số mã quyền RBAC.
import { PERMISSIONS } from '../../shared/constants/permissions.js';
// env: lấy giới hạn dung lượng ảnh UPLOAD_MAX_BYTES từ biến môi trường.
import { env } from '../../config/env.js';
// createServiceCatalogController: tầng controller điều phối HTTP sang service.
import { createServiceCatalogController } from './service-catalog.controller.js';

// Giới hạn tối đa 5 ảnh mỗi request và tối đa 10MB cho file Excel import.
const MAX_IMAGES_PER_REQUEST = 5;
const MAX_EXCEL_BYTES = 10 * 1024 * 1024;

// /services: xem công khai (người có service.read hoặc service.manage thấy cả dịch vụ đã ẩn);
// export Excel cần service.read hoặc service.manage; tạo/sửa/bật tắt, ảnh và import Excel cần service.manage.
export function createServiceCatalogRoutes(service, sessionService, { maxImageBytes = env.UPLOAD_MAX_BYTES } = {}) {
  const router = Router();
  const controller = createServiceCatalogController(service);
  // viewer: xác thực tùy chọn cho GET (app khách không cần token, web admin gửi token để xem thêm dịch vụ ẩn).
  const viewer = authenticateOptional(sessionService);
  // manage: bắt buộc đăng nhập và có quyền SERVICE_MANAGE cho thao tác tạo/sửa/ảnh/import.
  const manage = [authenticate(sessionService), requirePermission(PERMISSIONS.SERVICE_MANAGE)];

  // Khai báo /export, /import trước /:id để không bị hiểu là ID dịch vụ.
  // Export là thao tác xem: service.read hoặc service.manage đều được.
  router.get('/export', authenticate(sessionService),
    requireAnyPermission(PERMISSIONS.SERVICE_READ, PERMISSIONS.SERVICE_MANAGE), controller.exportExcel);
  router.post('/import', ...manage, multipartFiles({ field: 'file', maxFiles: 1, maxBytes: MAX_EXCEL_BYTES }), controller.importExcel);

  // Các tuyến đọc/tạo/sửa/đổi trạng thái dịch vụ.
  router.get('/', viewer, controller.list);
  router.get('/:id', viewer, controller.detail);
  // Tạo/sửa nhận JSON, hoặc multipart "data" (JSON) + ảnh ở "files" để lưu dịch vụ và ảnh trong một lần.
  const withImages = optionalMultipartJson({ field: 'files', maxFiles: MAX_IMAGES_PER_REQUEST, maxBytes: maxImageBytes });
  router.post('/', ...manage, withImages, controller.create);
  router.patch('/:id', ...manage, withImages, controller.update);
  router.patch('/:id/status', ...manage, controller.updateStatus);

  // Các tuyến quản lý gallery ảnh của dịch vụ.
  router.post('/:id/images', ...manage,
    multipartFiles({ field: 'files', maxFiles: MAX_IMAGES_PER_REQUEST, maxBytes: maxImageBytes }), controller.addImages);
  router.patch('/:id/images/:imageId', ...manage, controller.updateImage);
  router.delete('/:id/images/:imageId', ...manage, controller.deleteImage);

  return router;
}
