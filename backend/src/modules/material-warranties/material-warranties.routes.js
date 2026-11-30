import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission } from '../../shared/middlewares/authorize.js';
import { OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests/:id/material-warranties/:warrantyId/{replace,void} — văn phòng (cùng quyền với biên bản nghiệm thu)
// đổi linh kiện mới hoặc hủy bảo hành linh kiện. Danh sách bảo hành nằm trong chi tiết đơn (quotations[].items[].warranties).
export function createMaterialWarrantiesRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canManage = requireAnyPermission(...OFFICE_WORK_PERMISSIONS);
  const me = (req) => req.auth.account.user_id;

  router.post('/:id/material-warranties/:warrantyId/replace', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_WARRANTY_REPLACED', message: 'Đã thay linh kiện theo bảo hành.',
      data: await service.replace(me(req), req.params.id, req.params.warrantyId, req.body) })));
  router.post('/:id/material-warranties/:warrantyId/void', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_WARRANTY_VOIDED', message: 'Đã hủy bảo hành linh kiện.',
      data: await service.void(me(req), req.params.id, req.params.warrantyId, req.body) })));
  // Văn phòng nhập bảo hành linh kiện mua ngoài sau khi thợ gắn ảnh hóa đơn: { warranty_days, serial_number?, external_warranty_code? }.
  router.put('/:id/quotation-items/:itemId/warranty', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_WARRANTY_SET', message: 'Đã lưu bảo hành linh kiện.',
      data: await service.setExternalWarranty(me(req), req.params.id, req.params.itemId, req.body) })));
  return router;
}
