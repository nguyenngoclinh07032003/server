// Router của Express: đối tượng gom các đường dẫn API (URL) và hàm xử lý tương ứng.
import { Router } from 'express';
// multer: thư viện đọc dữ liệu multipart/form-data (kiểu gửi file từ app) thành req.file và req.body.
import multer from 'multer';
// Middleware kiểm tra đăng nhập: đọc access token ở header Authorization, hợp lệ thì gắn req.auth (ai đang gọi).
import { authenticate } from '../../shared/middlewares/authenticate.js';
// Middleware giới hạn số lần thao tác của một tài khoản (đếm trên Redis), vượt quá thì trả 429.
import { limitUserAction } from '../../shared/middlewares/rate-limit.js';
// hasPermission: hỏi true/false người gọi có quyền không; requireAnyPermission / requirePermission: chặn nếu thiếu quyền (403).
import { hasPermission, requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
// PERMISSIONS: danh sách mã quyền; OFFICE_WORK_PERMISSIONS: quyền của văn phòng (xem mọi đơn / quản lý đơn).
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
// Bọc hàm async: nếu service ném lỗi thì chuyển lỗi về error-handler chung (không làm sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';
// AppError: lỗi có mã HTTP + mã lỗi rõ ràng để trả về app.
import { AppError } from '../../shared/utils/app-error.js';
// env: cấu hình đọc từ file .env (ở đây dùng UPLOAD_MAX_BYTES = dung lượng ảnh tối đa).
import { env } from '../../config/env.js';

// Nhận đúng 1 file ở trường "file", giữ trong bộ nhớ (không ghi đĩa), giới hạn số trường và kích thước.
// maxBytes: dung lượng tối đa của một ảnh (byte).
function singleImage(maxBytes) {
  // parse: middleware của multer đã cấu hình sẵn, chỉ nhận một file tên trường là "file".
  const parse = multer({
    // memoryStorage: giữ file trong RAM (req.file.buffer) để kiểm tra byte đầu rồi đẩy thẳng lên Cloudinary.
    storage: multer.memoryStorage(),
    // Giới hạn chống tấn công: dung lượng file, 1 file, tối đa 6 trường chữ, mỗi trường 1024 byte, tổng 8 phần.
    limits: { fileSize: maxBytes, files: 1, fields: 6, fieldSize: 1024, parts: 8 },
  }).single('file');
  // Trả middleware bọc ngoài để đổi lỗi của multer thành AppError dễ hiểu cho app.
  return (req, res, next) => {
    // Request không gửi dạng multipart/form-data (vd. gửi JSON) -> 415 "kiểu dữ liệu không hỗ trợ".
    if (!req.is('multipart/form-data')) {
      // Dừng và báo app phải gửi ảnh bằng multipart/form-data.
      return next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send images using multipart/form-data.'));
    }
    // Cho multer đọc dữ liệu; đọc xong gọi hàm callback với error (nếu có).
    return parse(req, res, (error) => {
      // Không lỗi -> đi tiếp tới hàm xử lý chính.
      if (!error) return next();
      // File vượt dung lượng -> 413, báo giới hạn tính bằng MB (1048576 byte = 1 MB).
      if (error.code === 'LIMIT_FILE_SIZE') {
        // Dừng và báo lỗi file quá lớn.
        return next(new AppError(413, 'FILE_TOO_LARGE', `Images must be at most ${Math.round(maxBytes / 1048576)} MB.`));
      }
      // Lỗi khác của multer (nhiều file, sai tên trường, quá nhiều trường...) -> 400.
      if (error instanceof multer.MulterError) {
        // Dừng và nhắc chỉ gửi 1 ảnh ở trường "file".
        return next(new AppError(400, 'INVALID_UPLOAD', 'Invalid upload data (only 1 image in the "file" field).'));
      }
      // Lỗi đọc dữ liệu bất kỳ khác -> 400.
      return next(new AppError(400, 'INVALID_UPLOAD', 'Could not read the uploaded data.'));
    });
  };
}

// POST /uploads          : tải 1 ảnh (khách: request_id; thợ: job_id + evidence_type)
// GET  /uploads?request_id= | ?job_id= : danh sách ảnh
// GET  /uploads/:id      : 1 ảnh (URL xem có chữ ký); văn phòng (request.manage) xem được để đối soát (biên lai linh kiện...)
// routes.js gắn router này ở /api/v1/uploads; maxBytes mặc định lấy từ .env, test có thể truyền số khác.
export function createUploadsRoutes(service, sessionService, { maxBytes = env.UPLOAD_MAX_BYTES } = {}) {
  // Tạo router rỗng.
  const router = Router();
  // Mọi API bên dưới bắt buộc đăng nhập.
  router.use(authenticate(sessionService));
  // own: người có quyền tải ảnh (khách và thợ) — dùng cho tải lên, xem danh sách, sửa, xóa ảnh của mình.
  const own = requirePermission(PERMISSIONS.ATTACHMENT_UPLOAD);
  // viewer: người tải ảnh HOẶC văn phòng (xem mọi đơn / quản lý đơn) — dùng cho xem 1 ảnh.
  const viewer = requireAnyPermission(PERMISSIONS.ATTACHMENT_UPLOAD, ...OFFICE_WORK_PERMISSIONS);

  // POST /uploads: kiểm quyền -> giới hạn số lần tải (chống làm đầy kho ảnh) -> đọc file -> service lưu ảnh.
  // req.file: ảnh multer vừa đọc; req.body: các trường chữ kèm theo (request_id/job_id, evidence_type, description).
  router.post('/', own, limitUserAction(sessionService, 'upload'), singleImage(maxBytes), asyncHandler(async (req, res) =>
    success(res, {
      // 201 vì tạo mới một ảnh.
      status: 201, code: 'ATTACHMENT_UPLOADED', message: 'Image uploaded.',
      // req.auth.account: tài khoản đang đăng nhập (service dựa vào vai trò để biết gắn ảnh vào đơn hay vào việc).
      data: await service.upload(req.auth.account, req.body, req.file),
    })));
  // GET /uploads?request_id= hoặc ?job_id=: danh sách ảnh của một đơn / một việc.
  router.get('/', own, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENTS_RETRIEVED', message: 'Images retrieved.', data: await service.listAttachments(req.auth.account, req.query) })));
  // GET /uploads/:id: xem 1 ảnh; asStaff = true nếu người gọi là văn phòng (được xem mọi ảnh để đối soát).
  router.get('/:id', viewer, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_RETRIEVED', message: 'Image retrieved.',
      data: await service.getAttachment(req.auth.account, req.params.id, { asStaff: hasPermission(req, ...OFFICE_WORK_PERMISSIONS) }) })));
  // PATCH /uploads/:id: sửa ghi chú của ảnh mình đã tải.
  router.patch('/:id', own, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_UPDATED', message: 'Image note updated.', data: await service.updateAttachment(req.auth.account, req.params.id, req.body) })));
  // DELETE /uploads/:id: xóa ảnh mình đã tải (xóa cả bản ghi DB và file trên Cloudinary).
  router.delete('/:id', own, asyncHandler(async (req, res) =>
    success(res, { code: 'ATTACHMENT_DELETED', message: 'Image deleted.', data: await service.deleteAttachment(req.auth.account, req.params.id) })));
  // Trả router để routes.js gắn vào /uploads.
  return router;
}
