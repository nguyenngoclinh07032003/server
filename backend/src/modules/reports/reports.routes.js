import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /reports — báo cáo vận hành (quyền report.read: mặc định MANAGER). Chỉ đọc.
export function createReportsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.REPORT_READ));

  // Tổng quan đơn theo kỳ.
  router.get('/summary', asyncHandler(async (req, res) =>
    success(res, { code: 'REPORT_SUMMARY_RETRIEVED', message: 'Đã lấy báo cáo tổng hợp vận hành.', data: await service.summary(req.query) })));
  // Tải việc và kết quả của từng thợ trong kỳ.
  router.get('/technicians', asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_REPORT_RETRIEVED', message: 'Đã lấy báo cáo khối lượng công việc của thợ.', data: await service.technicians(req.query) })));
  // Danh sách việc cần chú ý (chờ, quá giờ hẹn, cần tái khám...).
  router.get('/jobs', asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_REPORT_RETRIEVED', message: 'Đã lấy danh sách công việc.', data: await service.jobs(req.query) })));
  return router;
}
