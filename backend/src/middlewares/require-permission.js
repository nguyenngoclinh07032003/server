import { asyncHandler } from '../utils/async-handler.js';
import { AppError } from '../utils/app-error.js';
import { createPermissionRepository } from '../repositories/permission.repository.js';

// Tạo guard kiểm tra quyền theo role_permission đọc trực tiếp từ DB mỗi request.
// Không dựa vào role_code và ADMIN không mặc nhiên vượt quyền (theo ghi chú schema).
export function createPermissionGuard(permissions = createPermissionRepository()) {
  return (permissionCode) =>
    asyncHandler(async (req, _res, next) => {
      const allowed = await permissions.hasPermission(req.auth.account.user_id, permissionCode);
      if (!allowed) throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này.');
      next();
    });
}

