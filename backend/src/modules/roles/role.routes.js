import { Router } from 'express';
import { createRoleController } from './role.controller.js';
import { createRoleService } from './role.service.js';
import { createPermissionRepository } from './permission.repository.js';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
import { AppError } from '../../shared/utils/app-error.js';

// Ma trận RBAC chỉ dành cho nhân sự nội bộ; cùng phạm vi với /settings/roles.
const staffOnly = requireAnyRole('ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN');

// Cho phép ADMIN hoặc tài khoản có quyền 'role.permission.manage'
function requireRolePermissionManage(permissionRepositoryFactory = createPermissionRepository) {
  return async (req, _res, next) => {
    try {
      if (!req.auth?.account) return next(new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.'));
      if (req.auth.account.role?.role_code === 'ADMIN') return next();
      const repo = permissionRepositoryFactory();
      const has = await repo.hasPermission(req.auth.account.user_id, 'role.permission.manage');
      if (!has) {
        return next(new AppError(403, 'FORBIDDEN', 'Bạn không có quyền quản trị phân quyền (role.permission.manage).'));
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export function createRoleRoutes(service = createRoleService(), sessionService, { permissionRepository = createPermissionRepository } = {}) {
  const router = Router();
  const controller = createRoleController(service);
  router.use(authenticate(sessionService), staffOnly);

  // GET /roles -> Danh sách vai trò hệ thống
  router.get('/', controller.listRoles);

  // GET /roles/permissions -> Danh sách quyền vai trò (hoặc ma trận quyền)
  router.get('/permissions', controller.listRolePermissions);

  // GET /roles/:id -> Chi tiết vai trò theo ID
  router.get('/:id', controller.getRoleDetail);

  // PUT /roles/:id/permissions -> Cập nhật quyền hạn của vai trò
  router.put('/:id/permissions', requireRolePermissionManage(permissionRepository), controller.updateRolePermissions);

  return router;
}

export function createPermissionRoutes(service = createRoleService(), sessionService) {
  const router = Router();
  const controller = createRoleController(service);
  router.use(authenticate(sessionService), staffOnly);

  // GET /permissions -> Danh mục tất cả quyền hạn
  router.get('/', controller.listPermissions);

  return router;
}
