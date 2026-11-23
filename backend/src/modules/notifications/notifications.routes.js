// Router của Express: đối tượng gom các đường dẫn API (URL) và hàm xử lý tương ứng.
import { Router } from 'express';
// Middleware kiểm tra đăng nhập: đọc access token ở header Authorization, hợp lệ thì gắn req.auth (ai đang gọi).
import { authenticate } from '../../shared/middlewares/authenticate.js';
// Bọc hàm async: nếu service ném lỗi thì chuyển lỗi về error-handler chung (không làm sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';

// GET /notifications, PATCH /notifications/read-all, PATCH /notifications/:id/read — mỗi người chỉ thấy thông báo gửi cho mình.
// Văn phòng nhận cảnh báo của tác vụ định kỳ (REQUEST_UNASSIGNED, TECHNICIAN_LATE, REQUEST_AUTO_CANCELLED).
// Mọi tài khoản đã đăng nhập (kể cả vai trò tự tạo) đều xem được thông báo của chính mình: không chặn theo tên vai trò.
// routes.js gắn router này ở /api/v1/notifications.
export function createNotificationsRoutes(service, sessionService) {
  // Tạo router rỗng.
  const router = Router();
  // Mọi API bên dưới bắt buộc đăng nhập; thiếu hoặc hết hạn token -> 401.
  router.use(authenticate(sessionService));
  // me(req): id tài khoản đang đăng nhập lấy từ token; dùng làm "người nhận" để không xem được thông báo của người khác.
  const me = (req) => req.auth.account.user_id;

  // GET /notifications?unread_only=&page=&limit=: hộp thông báo của mình + số chưa đọc (màn "Thông báo" trên app).
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATIONS_RETRIEVED', message: 'Notifications retrieved.', data: await service.list(me(req), req.query) })));
  // PATCH /notifications/read-all: nút "Đánh dấu tất cả đã đọc".
  router.patch('/read-all', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATIONS_READ', message: 'All notifications marked as read.', data: await service.markAllRead(me(req)) })));
  // PATCH /notifications/:id/read: đánh dấu một thông báo đã đọc; :id là mã thông báo trên URL.
  router.patch('/:id/read', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATION_READ', message: 'Notification marked as read.', data: await service.markRead(me(req), req.params.id) })));
  // Trả router để routes.js gắn vào /notifications.
  return router;
}
