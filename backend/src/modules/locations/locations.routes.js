import { Router } from 'express';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { createLocationsService } from './locations.service.js';

/**
 * /locations - danh mục hành chính công khai (không cần đăng nhập: màn đăng ký / thêm địa chỉ
 * cần dùng trước khi có token; dữ liệu là thông tin công khai, chỉ đọc).
 *   GET /locations/hanoi/wards?q=cau giay&type=phường
 */
export function createLocationsRoutes(service = createLocationsService()) {
  const router = Router();
  // Danh sách phường/xã Hà Nội, lọc theo q (không dấu) và type.
  router.get('/hanoi/wards', asyncHandler(async (req, res) => {
    // Danh mục gần như không đổi: cho app/web cache 1 ngày.
    res.set('Cache-Control', 'public, max-age=86400');
    success(res, { code: 'WARDS_RETRIEVED', message: 'Đã lấy danh sách phường/xã Hà Nội.', data: service.listHanoiWards(req.query) });
  }));
  return router;
}
