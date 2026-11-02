import { Router } from 'express';
import { createTechnicianSpecialtyController } from '../controllers/technician-specialty.controller.js';
import { createTechnicianSpecialtyService } from '../services/technician-specialty.service.js';
import { authenticate } from '../middlewares/authenticate.js';
import { requireRole } from '../middlewares/authorize.js';

export function createTechnicianSpecialtyRoutes(
  service = createTechnicianSpecialtyService(),
  sessionService,
) {
  const router = Router();
  const controller = createTechnicianSpecialtyController(service);

  // Yêu cầu xác thực đăng nhập và quyền Quản trị viên (ADMIN)
  if (sessionService) {
    router.use(authenticate(sessionService));
  }
  router.use(requireRole('ADMIN'));

  // GET /api/v1/admin/technicians/:user_id/specialties - Đọc danh sách chuyên môn
  router.get('/:user_id/specialties', controller.getSpecialties);

  // PUT /api/v1/admin/technicians/:user_id/specialties - Thay thế toàn bộ chuyên môn
  router.put('/:user_id/specialties', controller.updateSpecialties);

  return router;
}

