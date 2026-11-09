import { Router } from 'express';
import multer from 'multer';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { AppError } from '../../shared/utils/app-error.js';
import { env } from '../../config/env.js';

// Nhận đúng 1 file ở trường "file", giữ trong bộ nhớ (không ghi đĩa), giới hạn số trường và kích thước.
function singleImage(maxBytes) {
  const parse = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: 1, fields: 6, fieldSize: 1024, parts: 8 },
  }).single('file');
  return (req, res, next) => {
    if (!req.is('multipart/form-data')) {
      return next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Gửi ảnh bằng multipart/form-data.'));
    }
    return parse(req, res, (error) => {
      if (!error) return next();
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new AppError(413, 'FILE_TOO_LARGE', `Ảnh tối đa ${Math.round(maxBytes / 1048576)} MB.`));
      }
      if (error instanceof multer.MulterError) {
        return next(new AppError(400, 'INVALID_UPLOAD', 'Dữ liệu tải lên không hợp lệ (chỉ 1 ảnh ở trường "file").'));
      }
      return next(new AppError(400, 'INVALID_UPLOAD', 'Không đọc được dữ liệu tải lên.'));
    });
  };
}

// POST /uploads          : tải 1 ảnh (khách: request_id; thợ: job_id + evidence_type)
// GET  /uploads?request_id= | ?job_id= : danh sách ảnh
// GET  /uploads/:id      : 1 ảnh (URL xem có chữ ký)
export function createUploadsRoutes(service, sessionService, { maxBytes = env.UPLOAD_MAX_BYTES } = {}) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.ATTACHMENT_UPLOAD));

  router.post('/', singleImage(maxBytes), asyncHandler(async (req, res) =>
    success(res, {
      status: 201, code: 'ATTACHMENT_UPLOADED', message: 'Đã tải ảnh lên.',
      data: await service.upload(req.auth.account, req.body, req.file),
    })));
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENTS_RETRIEVED', message: 'Đã tải danh sách ảnh.', data: await service.listAttachments(req.auth.account, req.query) })));
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_RETRIEVED', message: 'Đã tải ảnh.', data: await service.getAttachment(req.auth.account, req.params.id) })));
  router.patch('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_UPDATED', message: 'Đã cập nhật ghi chú ảnh.', data: await service.updateAttachment(req.auth.account, req.params.id, req.body) })));
  router.delete('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_DELETED', message: 'Đã xóa ảnh.', data: await service.deleteAttachment(req.auth.account, req.params.id) })));
  return router;
}
