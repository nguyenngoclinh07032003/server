import { Router } from 'express';
import { createMenuService } from './menu.service.js';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';

/**
 * /menu - cây cho sidebar, và trang "Quản lý menu" (/settings/menus).
 *
 * ⚠ HAI NHÓM ROUTE, LUẬT KHÁC NHAU:
 *   GET /menu        KHÔNG gắn quyền, cố ý: ai đăng nhập cũng có menu, chỉ khác nội dung -
 *                    việc lọc nằm trong câu trả lời, không nằm ở cửa vào.
 *   /menu/admin/*    mọi handler PHẢI có menu.manage (gắn một lần bằng router.use bên dưới).
 *
 * Prefix `admin` chứ không phải đường dẫn trang: URL API đi theo tài nguyên, URL trang đi
 * theo điều hướng.
 */
export function createMenuRoutes(service = createMenuService(), sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // Người thao tác lấy từ token, không lấy từ body.
  const actor = (req) => ({ userId: req.auth.account.user_id });

  // Quyền lấy từ req.auth.permissions, nạp ở CHÍNH request này: gỡ quyền là mục menu tương
  // ứng biến mất ở lần tải trang kế tiếp, không phải 15 phút sau khi token hết hạn.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'MENU_RETRIEVED', message: 'Đã lấy menu.', data: await service.forUser([...req.auth.permissions]) })));

  const admin = Router();
  admin.use(requirePermission(PERMISSIONS.MENU_MANAGE));
  // Toàn bộ cây menu (kể cả mục tắt) cho trang Quản lý menu.
  admin.get('/', asyncHandler(async (_req, res) =>
    success(res, { code: 'MENU_TREE_RETRIEVED', message: 'Đã lấy toàn bộ cây menu.', data: await service.tree() })));
  // Đường dẫn cố định phải đứng trước '/:id'.
  admin.get('/permissions', asyncHandler(async (_req, res) =>
    success(res, { code: 'PERMISSIONS_LIST', message: 'Đã lấy danh mục quyền.', data: await service.permissions() })));
  // Kéo thả: đổi cha + thứ tự nhiều mục cùng lúc.
  admin.patch('/order', asyncHandler(async (req, res) =>
    success(res, { code: 'MENU_REORDERED', message: 'Đã cập nhật thứ tự menu.', data: await service.reorder(actor(req), req.body) })));
  // CRUD một mục menu.
  admin.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'MENU_RETRIEVED', message: 'Đã lấy mục menu.', data: await service.getById(req.params.id) })));
  admin.post('/', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'MENU_CREATED', message: 'Đã tạo mục menu.', data: await service.create(actor(req), req.body) })));
  admin.patch('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'MENU_UPDATED', message: 'Đã cập nhật mục menu.', data: await service.update(actor(req), req.params.id, req.body) })));
  admin.delete('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'MENU_DELETED', message: 'Đã xóa mục menu.', data: await service.remove(req.params.id) })));
  router.use('/admin', admin);

  return router;
}
