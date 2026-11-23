import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// GET /notifications, PATCH /notifications/read-all, PATCH /notifications/:id/read — mỗi người chỉ thấy thông báo gửi cho mình.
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
    success(res, { code: 'NOTIFICATIONS_RETRIEVED', message: 'Notifications retrieved.', data: await service.list(me(req), req.query) })));
  // Đánh dấu đã đọc tất cả (khai báo trước '/:id/read').
  router.patch('/read-all', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATIONS_READ', message: 'All notifications marked as read.', data: await service.markAllRead(me(req)) })));
  // Đánh dấu đã đọc 1 thông báo.
  router.patch('/:id/read', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATION_READ', message: 'Notification marked as read.', data: await service.markRead(me(req), req.params.id) })));
  return router;
}
