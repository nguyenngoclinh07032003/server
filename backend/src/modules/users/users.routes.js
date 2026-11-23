import { Router } from 'express';
import { getModels } from '../../db/sequelize.models.js';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { optionalMultipartJson } from '../../shared/middlewares/multipart-upload.js';
import { env } from '../../config/env.js';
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
  // Tạo/sửa tài khoản nhận JSON, hoặc multipart "data" (JSON) + 1 ảnh ở "avatar".
  const withAvatar = optionalMultipartJson({ field: 'avatar', maxFiles: 1, maxBytes: env.UPLOAD_MAX_BYTES });
  // Hồ sơ của chính mình: chỉ cần đăng nhập, không cần quyền riêng.
  router.get('/me', controller.me);
  router.patch('/me', withAvatar, controller.updateMe);

  // Tầng 2: phân quyền theo mã quyền (sửa được qua ma trận /roles/:id/permissions).
  const canRead = requirePermission(PERMISSIONS.USER_READ_ALL);
  router.get('/roles', canRead, controller.roles);
  router.get('/positions', canRead, controller.positions);
  router.get('/next-employee-code', canRead, controller.nextEmployeeCode);
  router.get('/', canRead, controller.list);
  router.get('/:id', canRead, controller.detail);

  // Tầng 3: thao tác ghi. Phạm vi quản lý (chỉ role nằm dưới mình, xem roles/account-scope.js) và bảo vệ
  // ADMIN cuối vẫn do service kiểm tra lại trong transaction.
  const canManagePositions = requirePermission(PERMISSIONS.POSITION_MANAGE);
  const canManage = requirePermission(PERMISSIONS.USER_MANAGE);
  router.post('/positions', canManagePositions, controller.createPosition);
  router.patch('/positions/:id', canManagePositions, controller.updatePosition);
  router.delete('/positions/:id', canManagePositions, controller.deactivatePosition);
  router.post('/', requirePermission(PERMISSIONS.USER_CREATE), withAvatar, controller.create);
  router.patch('/:id/status', canManage, controller.updateStatus);
  router.patch('/:id', canManage, withAvatar, controller.update);
  router.post('/:id/reset-password', canManage, controller.resetPassword);
  router.post('/:id/roles', requirePermission(PERMISSIONS.USER_ROLE_ASSIGN), controller.assignRole);
  router.delete('/:id', requirePermission(PERMISSIONS.USER_UPDATE), controller.deactivate);

  return router;
}
