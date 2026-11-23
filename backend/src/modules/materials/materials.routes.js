// Router: tạo nhóm tuyến Express cho bảng giá vật tư công khai.
import { Router } from 'express';
// asyncHandler: bọc hàm async để tự chuyển lỗi sang errorHandler trung tâm.
import { asyncHandler } from '../../shared/utils/async-handler.js';
// success: chuẩn hóa JSON trả về thành công.
import { success } from '../../shared/utils/response.js';
// createMaterialsService: service lọc và chuẩn hóa danh sách vật tư niêm yết.
import { createMaterialsService } from './materials.service.js';

/**
 * GET /customer/materials?q= : bảng giá vật tư niêm yết, công khai như /customer/services
 * (khách xem trước khi đặt). Không trả tồn kho hay thông tin nội bộ.
 */
// createPublicMaterialsRoutes: gắn route GET / (mount tại /customer/materials); nhận service (mặc định tạo thật).
export function createPublicMaterialsRoutes(service = createMaterialsService()) {
  const router = Router();
  // Nhận req.query (có thể chứa ?q= từ khóa tìm kiếm), cache 5 phút và gọi service.listPublic(req.query).
  router.get('/', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    success(res, { code: 'MATERIALS_RETRIEVED', message: 'Materials retrieved.', data: await service.listPublic(req.query) });
  }));
  return router;
}
