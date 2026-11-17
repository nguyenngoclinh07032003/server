import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /reports — báo cáo vận hành (quyền report.read: mặc định MANAGER, OFFICE_STAFF). Chỉ đọc.
export function createReportsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.REPORT_READ));

  router.get('/summary', asyncHandler(async (req, res) =>
    success(res, { code: 'REPORT_SUMMARY_RETRIEVED', message: 'Operational summary retrieved.', data: await service.summary(req.query) })));
  router.get('/technicians', asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_REPORT_RETRIEVED', message: 'Technician workload retrieved.', data: await service.technicians(req.query) })));
  router.get('/jobs', asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_REPORT_RETRIEVED', message: 'Job list retrieved.', data: await service.jobs(req.query) })));
  return router;
}
