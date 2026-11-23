// Router của Express: đối tượng gom các đường dẫn API (URL) và hàm xử lý tương ứng.
import { Router } from 'express';
// Bọc hàm async: nếu service ném lỗi thì chuyển lỗi về error-handler chung (không làm sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';
// Service danh mục phường/xã Hà Nội.
import { createLocationsService } from './locations.service.js';

/**
 * /locations - danh mục hành chính công khai (không cần đăng nhập: màn đăng ký / thêm địa chỉ
 * cần dùng trước khi có token; dữ liệu là thông tin công khai, chỉ đọc).
 *   GET /locations/hanoi/wards?q=cau giay&type=phường
 */
export function createLocationsRoutes(service = createLocationsService()) {
  // Tạo router rỗng (không gắn authenticate vì API này công khai).
  const router = Router();
  // GET /locations/hanoi/wards: danh sách phường/xã Hà Nội, lọc theo chữ tìm (q) và loại (type).
  router.get('/hanoi/wards', asyncHandler(async (req, res) => {
    // Danh mục gần như không đổi: cho app/web cache 1 ngày.
    res.set('Cache-Control', 'public, max-age=86400');
    // Trả danh sách phường/xã đã lọc theo req.query.
    success(res, { code: 'WARDS_RETRIEVED', message: 'Hà Nội wards retrieved.', data: service.listHanoiWards(req.query) });
  }));
  // Trả router để routes.js gắn vào /locations.
  return router;
}
