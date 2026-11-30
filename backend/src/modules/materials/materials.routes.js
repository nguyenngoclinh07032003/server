import { Router } from 'express';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { createMaterialsService } from './materials.service.js';

/**
 * GET /customer/materials?q= : bảng giá vật tư niêm yết, công khai như /customer/services
 * (khách xem trước khi đặt). Không trả tồn kho hay thông tin nội bộ. Có warranty_days (số ngày bảo hành linh kiện).
 */
// createPublicMaterialsRoutes: gắn route GET / (mount tại /customer/materials); nhận service (mặc định tạo thật).
export function createPublicMaterialsRoutes(service = createMaterialsService()) {
  const router = Router();
  // Bảng giá vật tư, cho cache công khai 5 phút.
  router.get('/', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    success(res, { code: 'MATERIALS_RETRIEVED', message: 'Đã lấy danh sách vật tư.', data: await service.listPublic(req.query) });
  }));
  return router;
}

/**
 * /office/materials — văn phòng / quản lý xem vật tư và đặt số ngày bảo hành linh kiện.
 *   GET /?q=                 : danh sách (xem: service.read / service.manage / việc văn phòng)
 *   PATCH /:id/warranty      : { warranty_days: 1..3650 | null } (chỉ service.manage: ADMIN, MANAGER)
 */
export function createOfficeMaterialsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canView = requireAnyPermission(PERMISSIONS.SERVICE_READ, PERMISSIONS.SERVICE_MANAGE, ...OFFICE_WORK_PERMISSIONS);
  const canManage = requireAnyPermission(PERMISSIONS.SERVICE_MANAGE);
  router.get('/', canView, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIALS_RETRIEVED', message: 'Đã lấy danh sách vật tư.', data: await service.listForOffice(req.query) })));
  router.patch('/:id/warranty', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_WARRANTY_DAYS_UPDATED', message: 'Đã cập nhật số ngày bảo hành vật tư.',
      data: await service.setWarrantyDays(req.auth.account.user_id, req.params.id, req.body) })));
  return router;
}
