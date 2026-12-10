import { Router } from 'express';
import { authenticate, authenticateOptional } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { multipartFiles, optionalMultipartJson } from '../../shared/middlewares/multipart-upload.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { env } from '../../config/env.js';
import { createServiceCatalogController } from './service-catalog.controller.js';

// Giới hạn tối đa 5 ảnh mỗi request và tối đa 10MB cho file Excel import.
const MAX_IMAGES_PER_REQUEST = 5;
const MAX_EXCEL_BYTES = 10 * 1024 * 1024;

// /services: xem công khai (người có service.read hoặc service.manage thấy cả dịch vụ đã ẩn);
// export Excel cần service.read hoặc service.manage; tạo/sửa/bật tắt, ảnh và import Excel cần service.manage.
export function createServiceCatalogRoutes(service, sessionService, { maxImageBytes = env.UPLOAD_MAX_BYTES } = {}) {
  const router = Router();
  const controller = createServiceCatalogController(service);
  const viewer = authenticateOptional(sessionService);
  const manage = [authenticate(sessionService), requirePermission(PERMISSIONS.SERVICE_MANAGE)];

  // Khai báo /export, /import trước /:id để không bị hiểu là ID dịch vụ.
  // Export là thao tác xem: service.read hoặc service.manage đều được.
  router.get('/export', authenticate(sessionService),
    requireAnyPermission(PERMISSIONS.SERVICE_READ, PERMISSIONS.SERVICE_MANAGE), controller.exportExcel);
  router.post('/import', ...manage, multipartFiles({ field: 'file', maxFiles: 1, maxBytes: MAX_EXCEL_BYTES }), controller.importExcel);

  // Xem danh sách / chi tiết: không bắt đăng nhập, có token thì xét quyền để xem bản quản trị.
  router.get('/', viewer, controller.list);
  router.get('/:id', viewer, controller.detail);
  // Tạo/sửa nhận JSON, hoặc multipart "data" (JSON) + ảnh ở "files" để lưu dịch vụ và ảnh trong một lần.
  const withImages = optionalMultipartJson({ field: 'files', maxFiles: MAX_IMAGES_PER_REQUEST, maxBytes: maxImageBytes });
  router.post('/', ...manage, withImages, controller.create);
  router.patch('/:id', ...manage, withImages, controller.update);
  router.patch('/:id/status', ...manage, controller.updateStatus);
  // Quy trình mẫu (các bước checklist): xem bản quản trị (cả dịch vụ đã ẩn) cần service.read hoặc service.manage;
  // ghi = gửi cả danh sách, thay toàn bộ.
  router.get('/:id/procedure', authenticate(sessionService),
    requireAnyPermission(PERMISSIONS.SERVICE_READ, PERMISSIONS.SERVICE_MANAGE), controller.procedure);
  router.put('/:id/procedure', ...manage, controller.replaceProcedure);

  // Quản lý gallery ảnh của dịch vụ.
  router.post('/:id/images', ...manage,
    multipartFiles({ field: 'files', maxFiles: MAX_IMAGES_PER_REQUEST, maxBytes: maxImageBytes }), controller.addImages);
  router.patch('/:id/images/:imageId', ...manage, controller.updateImage);
  router.delete('/:id/images/:imageId', ...manage, controller.deleteImage);

  return router;
}
