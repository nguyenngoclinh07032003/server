import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// GET /notifications, PATCH /notifications/read-all, PATCH /notifications/:id/read
export function createNotificationsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyRole('CUSTOMER', 'TECHNICIAN'));
  const me = (req) => req.auth.account.user_id;

  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATIONS_RETRIEVED', message: 'Notifications retrieved.', data: await service.list(me(req), req.query) })));
  router.patch('/read-all', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATIONS_READ', message: 'All notifications marked as read.', data: await service.markAllRead(me(req)) })));
  router.patch('/:id/read', asyncHandler(async (req, res) =>
    success(res, { code: 'NOTIFICATION_READ', message: 'Notification marked as read.', data: await service.markRead(me(req), req.params.id) })));
  return router;
}
