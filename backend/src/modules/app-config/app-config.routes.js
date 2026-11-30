import { Router } from 'express';
import { success } from '../../shared/utils/response.js';
import { createAppConfigService } from './app-config.service.js';

/**
 * GET /config/public : chính sách hệ thống cho app (phí kiểm tra, bán kính check-in, mức trễ, quy tắc điểm, hạng).
 * Công khai, chỉ đọc: app cần trước khi đăng nhập (màn đặt lịch, màn điểm thưởng).
 */
// createAppConfigRoutes: tạo router cho nhánh /config; nhận tham số service (mặc định tạo service thật, test truyền giả).
export function createAppConfigRoutes(service = createAppConfigService()) {
  const router = Router();
  // Cho cache công khai 5 phút. Handler đồng bộ nên không cần asyncHandler.
  router.get('/public', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    success(res, { code: 'CONFIG_RETRIEVED', message: 'Public configuration retrieved.', data: service.getPublicConfig() });
  });
  return router;
}
