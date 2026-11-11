import { Router } from 'express';
import { success } from '../../shared/utils/response.js';
import { createAppConfigService } from './app-config.service.js';

/**
 * GET /config/public : chính sách hệ thống cho app (phí kiểm tra, bán kính check-in, mức trễ, quy tắc điểm, hạng).
 * Công khai, chỉ đọc: app cần trước khi đăng nhập (màn đặt lịch, màn điểm thưởng).
 */
export function createAppConfigRoutes(service = createAppConfigService()) {
  const router = Router();
  router.get('/public', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    success(res, { code: 'CONFIG_RETRIEVED', message: 'Public configuration retrieved.', data: service.getPublicConfig() });
  });
  return router;
}
