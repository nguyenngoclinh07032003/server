import { Router } from 'express';
import { createRoleController } from './role.controller.js';
import { createRoleService } from './role.service.js';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';

/**
 * /roles - vai trò và ma trận quyền.
 *
 * ⚠ Handler GHI nào ở đây cũng PHẢI có requirePermission. Quên là mở cho mọi nhân viên
 * đăng nhập tự cấp quyền cho mình.
 */
export function createRoleRoutes(service = createRoleService(), sessionService) {
  const router = Router();
  const controller = createRoleController(service);
  router.use(authenticate(sessionService));

  const canRead = requirePermission(PERMISSIONS.ROLE_READ);
  router.get('/', canRead, controller.listRoles);
  // Đường dẫn cố định phải đứng trước '/:id'.
  router.get('/permissions', canRead, controller.listRolePermissions);
  router.get('/:id', canRead, controller.getRoleDetail);

  const canManage = requirePermission(PERMISSIONS.ROLE_MANAGE);
  router.post('/', canManage, controller.createRole);
  router.patch('/:id', canManage, controller.updateRole);
  router.delete('/:id', canManage, controller.deleteRole);
  // Ma trận quyền là quyền riêng: người sửa tên role chưa chắc được phép cấp quyền.
  router.put('/:id/permissions', requirePermission(PERMISSIONS.ROLE_PERMISSION_MANAGE), controller.setPermissions);

  return router;
}

// /permissions - chỉ đọc danh mục quyền, cần permission.read.
export function createPermissionRoutes(service = createRoleService(), sessionService) {
  const router = Router();
  const controller = createRoleController(service);
  router.use(authenticate(sessionService), requirePermission(PERMISSIONS.PERMISSION_READ));
  router.get('/', controller.listPermissions);
  return router;
}
