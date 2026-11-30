import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Mọi thao tác thông báo đều giới hạn vào thông báo gửi cho người đang đăng nhập.
// Văn phòng nhận cảnh báo của tác vụ định kỳ (REQUEST_UNASSIGNED, TECHNICIAN_LATE, REQUEST_AUTO_CANCELLED).
// Mọi tài khoản đã đăng nhập (kể cả vai trò tự tạo) đều xem được thông báo của chính mình: không chặn theo tên vai trò.
// routes.js gắn router này ở /api/v1/notifications.
export function createNotificationsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // user_id của người đang đăng nhập (lấy từ token, không nhận từ client).
  const me = (req) => req.auth.account.user_id;

  // Danh sách thông báo của tôi (kèm số chưa đọc).
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATIONS_RETRIEVED', message: 'Đã lấy danh sách thông báo.', data: await service.list(me(req), req.query) })));
  // Đánh dấu đã đọc tất cả (khai báo trước '/:id/read').
  router.patch('/read-all', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATIONS_READ', message: 'Đã đánh dấu tất cả thông báo là đã đọc.', data: await service.markAllRead(me(req)) })));
  // Xóa các thông báo đã đọc (dùng cho nút "Xóa đã đọc" trên web).
  router.delete('/read', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATIONS_READ_DELETED', message: 'Đã xóa các thông báo đã đọc.', data: await service.deleteRead(me(req)) })));
  // Xóa toàn bộ thông báo của người đang đăng nhập (dùng cho nút dọn sạch trên app).
  router.delete('/', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATIONS_DELETED', message: 'Đã xóa tất cả thông báo.', data: await service.deleteAll(me(req)) })));
  // Đánh dấu đã đọc 1 thông báo.
  router.patch('/:id/read', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATION_READ', message: 'Đã đánh dấu thông báo là đã đọc.', data: await service.markRead(me(req), req.params.id) })));
  // Xóa một thông báo của người đang đăng nhập.
  router.delete('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATION_DELETED', message: 'Đã xóa thông báo.', data: await service.deleteOne(me(req), req.params.id) })));
  return router;
}
