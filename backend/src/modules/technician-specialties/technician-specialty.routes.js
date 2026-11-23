import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createTechnicianSpecialtyController } from './technician-specialty.controller.js';

// Chuyên môn thợ dưới /admin/technicians/:user_id/specialties: cần specialty.manage.
export function createTechnicianSpecialtyRoutes(service, sessionService) {
  const router = Router();
  const controller = createTechnicianSpecialtyController(service);
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.SPECIALTY_MANAGE));

  // Xem chuyên môn của thợ.
  router.get('/:user_id/specialties', controller.list);
  // Thay toàn bộ chuyên môn của thợ.
  router.put('/:user_id/specialties', controller.replace);

  return router;
}

// GET /services/:id/technicians: thợ phù hợp với dịch vụ, cho nhân viên nội bộ khi phân công.
// Guard gắn theo từng route để không ảnh hưởng các route công khai /services khác.
export function createServiceTechnicianRoutes(service, sessionService) {
  const router = Router();
  const controller = createTechnicianSpecialtyController(service);
  router.get(
    '/:id/technicians',
    authenticate(sessionService),
    requirePermission(PERMISSIONS.SPECIALTY_READ),
    controller.listForService,
  );
  return router;
}
