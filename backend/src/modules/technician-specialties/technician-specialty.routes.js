import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireRole } from '../../shared/middlewares/authorize.js';
import { createTechnicianSpecialtyController } from './technician-specialty.controller.js';

// Chuyên môn thợ dưới /admin/technicians/:user_id/specialties: chỉ ADMIN đã đăng nhập.
export function createTechnicianSpecialtyRoutes(service, sessionService) {
  const router = Router();
  const controller = createTechnicianSpecialtyController(service);
  router.use(authenticate(sessionService));
  router.use(requireRole('ADMIN'));

  router.get('/:user_id/specialties', controller.list);
  router.put('/:user_id/specialties', controller.replace);

  return router;
}
