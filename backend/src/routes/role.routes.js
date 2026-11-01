import { Router } from 'express';
import { createRoleController } from '../controllers/role.controller.js';
import { createRoleService } from '../services/role.service.js';

export function createRoleRoutes(service = createRoleService()) {
  const router = Router();
  const controller = createRoleController(service);

  // GET /roles -> Danh sách vai trò hệ thống
  router.get('/', controller.listRoles);

  // GET /roles/permissions -> Danh sách quyền vai trò (hoặc ma trận quyền)
  router.get('/permissions', controller.listRolePermissions);

  // GET /roles/:id -> Chi tiết vai trò theo ID
  router.get('/:id', controller.getRoleDetail);

  return router;
}

export function createPermissionRoutes(service = createRoleService()) {
  const router = Router();
  const controller = createRoleController(service);

  // GET /permissions -> Danh mục tất cả quyền hạn
  router.get('/', controller.listPermissions);

  return router;
}
