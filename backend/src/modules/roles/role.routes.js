import { Router } from 'express';
import { createRoleController } from './role.controller.js';
import { createRoleService } from './role.service.js';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';

// Ma trận RBAC chỉ dành cho nhân sự nội bộ; cùng phạm vi với /settings/roles.
const staffOnly = requireAnyRole('ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN');

<<<<<<< Updated upstream
=======
// Vai trò và quyền hạn cố định theo dữ liệu tham chiếu trong DB; API chỉ cho đọc, không thêm/sửa/xóa.
>>>>>>> Stashed changes
export function createRoleRoutes(service = createRoleService(), sessionService) {
  const router = Router();
  const controller = createRoleController(service);
  router.use(authenticate(sessionService), staffOnly);

  // GET /roles -> Danh sách vai trò hệ thống
  router.get('/', controller.listRoles);

  // GET /roles/permissions -> Danh sách quyền vai trò (hoặc ma trận quyền)
  router.get('/permissions', controller.listRolePermissions);

  // GET /roles/:id -> Chi tiết vai trò theo ID
  router.get('/:id', controller.getRoleDetail);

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
