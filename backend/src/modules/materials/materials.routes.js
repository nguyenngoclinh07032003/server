import { Router } from 'express';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { createMaterialsService } from './materials.service.js';

/**
 * GET /customer/materials?q= : bảng giá vật tư niêm yết, công khai như /customer/services
 * (khách xem trước khi đặt). Không trả tồn kho hay thông tin nội bộ.
 */
export function createPublicMaterialsRoutes(service = createMaterialsService()) {
  const router = Router();
  router.get('/', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    success(res, { code: 'MATERIALS_RETRIEVED', message: 'Materials retrieved.', data: await service.listPublic(req.query) });
  }));
  return router;
}
