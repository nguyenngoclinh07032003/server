import { Router } from 'express';
import multer from 'multer';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { limitUserAction } from '../../shared/middlewares/rate-limit.js';
import { hasPermission, requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { AppError } from '../../shared/utils/app-error.js';
import { ATTACHMENT_MEDIA_PATH } from '../../shared/utils/attachment-media.js';
import { env } from '../../config/env.js';

// Nhận đúng 1 file ở trường "file", giữ trong bộ nhớ (không ghi đĩa), giới hạn số trường và kích thước.
// maxBytes: dung lượng tối đa của một ảnh (byte).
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

// Mobile renders image_url directly; preserve the absolute URL used by older uploads.
function withMediaOrigin(req, result) {
  const origin = `${req.protocol}://${req.get('host')}`;
  const map = (attachment) => attachment.image_url?.startsWith(`${ATTACHMENT_MEDIA_PATH}/`)
    ? { ...attachment, image_url: origin + attachment.image_url }
    : attachment;
  return result.items ? { ...result, items: result.items.map(map) } : { ...result, attachment: map(result.attachment) };
}

// POST /uploads          : tải 1 ảnh (khách: request_id; thợ: job_id + evidence_type)
// GET  /uploads?request_id= | ?job_id= : danh sách ảnh
// GET  /uploads/:id      : 1 ảnh (URL xem có chữ ký); văn phòng (request.manage) xem được để đối soát (biên lai linh kiện...)
// routes.js gắn router này ở /api/v1/uploads; maxBytes mặc định lấy từ .env, test có thể truyền số khác.
export function createUploadsRoutes(service, sessionService, { maxBytes = env.UPLOAD_MAX_BYTES } = {}) {
  const router = Router();
  router.use(authenticate(sessionService));
  const own = requirePermission(PERMISSIONS.ATTACHMENT_UPLOAD);
  const viewer = requireAnyPermission(PERMISSIONS.ATTACHMENT_UPLOAD, ...OFFICE_WORK_PERMISSIONS);

  // Tải 1 ảnh lên (có giới hạn tần suất theo người dùng).
  router.post('/', own, limitUserAction(sessionService, 'upload'), singleImage(maxBytes), asyncHandler(async (req, res) =>
    success(res, {
      status: 201, code: 'ATTACHMENT_UPLOADED', message: 'Image uploaded.',
      data: withMediaOrigin(req, await service.upload(req.auth.account, req.body, req.file)),
    })));
  // Danh sách ảnh theo đơn (request_id) hoặc theo việc (job_id).
  router.get('/', own, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENTS_RETRIEVED', message: 'Images retrieved.', data: withMediaOrigin(req, await service.listAttachments(req.auth.account, req.query)) })));
  // Xem 1 ảnh; nhân viên văn phòng (asStaff) bỏ qua kiểm tra sở hữu.
  router.get('/:id', viewer, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_RETRIEVED', message: 'Image retrieved.',
      data: withMediaOrigin(req, await service.getAttachment(req.auth.account, req.params.id, { asStaff: hasPermission(req, ...OFFICE_WORK_PERMISSIONS) })) })));
  // Sửa ghi chú ảnh của chính mình.
  router.patch('/:id', own, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_UPDATED', message: 'Image note updated.', data: withMediaOrigin(req, await service.updateAttachment(req.auth.account, req.params.id, req.body)) })));
  // Xóa ảnh của chính mình.
  router.delete('/:id', own, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_DELETED', message: 'Image deleted.', data: await service.deleteAttachment(req.auth.account, req.params.id) })));
  return router;
}
