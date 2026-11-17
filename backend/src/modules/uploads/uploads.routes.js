import { Router } from 'express';
import multer from 'multer';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { limitUserAction } from '../../shared/middlewares/rate-limit.js';
import { hasPermission, requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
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
      return next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send images using multipart/form-data.'));
    }
    return parse(req, res, (error) => {
      if (!error) return next();
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new AppError(413, 'FILE_TOO_LARGE', `Images must be at most ${Math.round(maxBytes / 1048576)} MB.`));
      }
      if (error instanceof multer.MulterError) {
        return next(new AppError(400, 'INVALID_UPLOAD', 'Invalid upload data (only 1 image in the "file" field).'));
      }
      return next(new AppError(400, 'INVALID_UPLOAD', 'Could not read the uploaded data.'));
    });
  };
}

// POST /uploads          : tải 1 ảnh (khách: request_id; thợ: job_id + evidence_type)
// GET  /uploads?request_id= | ?job_id= : danh sách ảnh
// GET  /uploads/:id      : 1 ảnh (URL xem có chữ ký); văn phòng (request.manage) xem được để đối soát (biên lai linh kiện...)
export function createUploadsRoutes(service, sessionService, { maxBytes = env.UPLOAD_MAX_BYTES } = {}) {
  const router = Router();
  router.use(authenticate(sessionService));
  const own = requirePermission(PERMISSIONS.ATTACHMENT_UPLOAD);
  const viewer = requireAnyPermission(PERMISSIONS.ATTACHMENT_UPLOAD, ...OFFICE_WORK_PERMISSIONS);

  router.post('/', own, limitUserAction(sessionService, 'upload'), singleImage(maxBytes), asyncHandler(async (req, res) =>
    success(res, {
      status: 201, code: 'ATTACHMENT_UPLOADED', message: 'Image uploaded.',
      data: await service.upload(req.auth.account, req.body, req.file),
    })));
  router.get('/', own, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENTS_RETRIEVED', message: 'Images retrieved.', data: await service.listAttachments(req.auth.account, req.query) })));
  router.get('/:id', viewer, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_RETRIEVED', message: 'Image retrieved.',
      data: await service.getAttachment(req.auth.account, req.params.id, { asStaff: hasPermission(req, ...OFFICE_WORK_PERMISSIONS) }) })));
  router.patch('/:id', own, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_UPDATED', message: 'Image note updated.', data: await service.updateAttachment(req.auth.account, req.params.id, req.body) })));
  router.delete('/:id', own, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_DELETED', message: 'Image deleted.', data: await service.deleteAttachment(req.auth.account, req.params.id) })));
  return router;
}
