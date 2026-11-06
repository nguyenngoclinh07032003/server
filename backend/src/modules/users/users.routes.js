import { Router } from 'express';
import { getModels } from '../../db/sequelize.models.js';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireRole, requireAnyRole } from '../../shared/middlewares/authorize.js';
import { createUsersController } from './users.controller.js';
import { createUsersService } from './users.service.js';

// Chỉ gắn xác thực, phân quyền và handler; xử lý nằm ở controller/service/repository.
export function createUsersRoutes(
  sessionService,
  { models = getModels(), service = createUsersService({ models, sessionService }) } = {},
) {
  const router = Router();
  const controller = createUsersController(service);

  // Tầng 1: mọi request vào /users bắt buộc có Bearer token hợp lệ (401 nếu chưa đăng nhập).
  router.use(authenticate(sessionService));
  router.get('/me', controller.me);
  router.patch('/me', controller.updateMe);

  // Tầng 2: chỉ ADMIN và MANAGER được đọc danh sách nhân sự, chức vụ, vai trò (403 với role khác).
  const canRead = requireAnyRole('ADMIN', 'MANAGER');
  router.get('/roles', canRead, controller.roles);
  router.get('/positions', canRead, controller.positions);
  router.get('/next-employee-code', canRead, controller.nextEmployeeCode);
  router.get('/', canRead, controller.list);
  router.get('/:id', canRead, controller.detail);

  // Tầng 3: chỉ ADMIN được sửa, đổi trạng thái, đặt lại mật khẩu; tạo, gán vai trò và xóa mềm mở thêm cho MANAGER
  // (chỉ với OFFICE_STAFF/TECHNICIAN/CUSTOMER, service kiểm tra lại trong transaction).
  const adminOrManager = requireAnyRole('ADMIN', 'MANAGER');
  const adminOnly = requireRole('ADMIN');
  router.post('/positions', adminOnly, controller.createPosition);
  router.patch('/positions/:id', adminOnly, controller.updatePosition);
  router.delete('/positions/:id', adminOnly, controller.deactivatePosition);
  router.post('/', adminOrManager, controller.create);
  router.patch('/:id/status', adminOnly, controller.updateStatus);
  router.patch('/:id', adminOnly, controller.update);
  router.post('/:id/reset-password', adminOnly, controller.resetPassword);
  router.post('/:id/roles', adminOrManager, controller.assignRole);
  router.delete('/:id', adminOrManager, controller.deactivate);

  return router;
}
