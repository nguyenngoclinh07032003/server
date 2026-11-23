// Router: tạo nhóm tuyến API con của Express.
import { Router } from 'express';
// success: hàm chuẩn hóa response JSON { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';
// createAppConfigService: service gom các chính sách công khai từ env và hằng số nghiệp vụ.
import { createAppConfigService } from './app-config.service.js';

/**
 * GET /config/public : chính sách hệ thống cho app (phí kiểm tra, bán kính check-in, mức trễ, quy tắc điểm, hạng).
 * Công khai, chỉ đọc: app cần trước khi đăng nhập (màn đặt lịch, màn điểm thưởng).
 */
// createAppConfigRoutes: tạo router cho nhánh /config; nhận tham số service (mặc định tạo service thật, test truyền giả).
export function createAppConfigRoutes(service = createAppConfigService()) {
  // router: thực thể Express Router chứa các endpoint của phân hệ app-config.
  const router = Router();
  // GET /config/public: lấy cấu hình công khai (không cần token), cache HTTP 300 giây (5 phút) để giảm tải server.
  router.get('/public', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    // Gọi service.getPublicConfig() để lấy object cấu hình rồi trả về theo định dạng chuẩn.
    success(res, { code: 'CONFIG_RETRIEVED', message: 'Public configuration retrieved.', data: service.getPublicConfig() });
  });
  return router;
}
