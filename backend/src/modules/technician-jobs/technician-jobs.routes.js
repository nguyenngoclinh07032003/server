import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Tuyến App Thợ: đọc cần request.read.assigned, ghi cần visit.update.assigned, GPS cần location.update.own.
// user_id luôn lấy từ phiên, không lấy từ body; service kiểm tra phân công của chính thợ đó.
export function createTechnicianJobsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED));
  const canWrite = requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED);
  const me = (req) => req.auth.account.user_id;

  router.get('/materials', asyncHandler(async (_req, res) =>
    success(res, { code: 'MATERIALS_RETRIEVED', message: 'Materials retrieved.', data: await service.listMaterials() })));
  router.get('/open-requests', asyncHandler(async (req, res) =>
    success(res, { code: 'OPEN_REQUESTS_RETRIEVED', message: 'Open jobs retrieved.', data: await service.listOpenRequests(me(req)) })));
  router.post('/open-requests/:id/accept', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'OPEN_REQUEST_ACCEPTED', message: 'Job accepted.', data: await service.acceptOpenRequest(me(req), req.params.id) })));
  router.post('/open-requests/:id/decline', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'OPEN_REQUEST_DECLINED', message: 'Job skipped.', data: await service.declineOpenRequest(me(req), req.params.id, req.body) })));
  router.put('/location', requirePermission(PERMISSIONS.LOCATION_UPDATE_OWN), asyncHandler(async (req, res) =>
    success(res, { code: 'LOCATION_UPDATED', message: 'GPS location updated.', data: await service.updateLocation(me(req), req.body) })));
  router.get('/reviews', asyncHandler(async (req, res) =>
    success(res, { code: 'REVIEWS_RETRIEVED', message: 'Customer reviews retrieved.', data: await service.listMyReviews(me(req), req.query) })));
  // Đường dẫn cố định ở trên phải đứng trước '/:id'.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'JOBS_RETRIEVED', message: 'Jobs retrieved.', data: await service.listJobs(me(req), req.query) })));
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_RETRIEVED', message: 'Job details retrieved.', data: await service.getJob(me(req), req.params.id) })));
  router.patch('/:id/start', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_STARTED', message: 'Checked in and job started.', data: await service.startJob(me(req), req.params.id) })));
  router.post('/:id/diagnosis', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'DIAGNOSIS_RECORDED', message: 'Diagnosis recorded.', data: await service.submitDiagnosis(me(req), req.params.id, req.body) })));
  router.patch('/:id/diagnosis/:diagnosisId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'DIAGNOSIS_UPDATED', message: 'Diagnosis updated.', data: await service.updateDiagnosis(me(req), req.params.id, req.params.diagnosisId, req.body) })));
  router.post('/:id/quotation', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'QUOTATION_SUBMITTED', message: 'Quotation sent to the customer.', data: await service.submitQuotation(me(req), req.params.id, req.body) })));
  router.post('/:id/materials', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'MATERIAL_USAGE_RECORDED', message: 'Material usage recorded.', data: await service.recordMaterialUsage(me(req), req.params.id, req.body) })));
  router.patch('/:id/travel', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'TRAVEL_STARTED', message: 'Travel to the customer started.', data: await service.startTravel(me(req), req.params.id) })));
  router.patch('/:id/arrive', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'ARRIVED', message: 'Checked in at the customer location.', data: await service.arrive(me(req), req.params.id, req.body) })));
  router.post('/:id/remind-quote', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'QUOTE_REMINDER_SENT', message: 'Reminder sent to the customer.', data: await service.remindQuotation(me(req), req.params.id) })));
  router.post('/:id/release', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_RELEASED', message: 'Job released.', data: await service.releaseJob(me(req), req.params.id, req.body) })));
  router.post('/:id/progress', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'PROGRESS_RECORDED', message: 'Progress updated.', data: await service.addProgress(me(req), req.params.id, req.body) })));
  router.patch('/:id/progress/:progressId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PROGRESS_UPDATED', message: 'Progress note updated.', data: await service.updateProgress(me(req), req.params.id, req.params.progressId, req.body) })));
  router.delete('/:id/progress/:progressId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PROGRESS_REMOVED', message: 'Progress note removed.', data: await service.removeProgress(me(req), req.params.id, req.params.progressId) })));
  router.patch('/:id/materials/:usageId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_USAGE_UPDATED', message: 'Material usage updated.', data: await service.updateMaterialUsage(me(req), req.params.id, req.params.usageId, req.body) })));
  router.delete('/:id/materials/:usageId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_USAGE_REMOVED', message: 'Material usage removed.', data: await service.removeMaterialUsage(me(req), req.params.id, req.params.usageId) })));
  // Ảnh biên lai cho linh kiện mua ngoài (dòng báo giá đã được khách duyệt).
  router.patch('/:id/quotation-items/:itemId/receipt', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'RECEIPT_ATTACHED', message: 'Receipt attached.', data: await service.attachReceipt(me(req), req.params.id, req.params.itemId, req.body) })));
  router.get('/:id/procedure', asyncHandler(async (req, res) =>
    success(res, { code: 'PROCEDURE_RETRIEVED', message: 'Job procedure retrieved.', data: await service.getProcedure(me(req), req.params.id) })));
  router.patch('/:id/procedure/:stepId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PROCEDURE_STEP_UPDATED', message: 'Procedure step updated.', data: await service.updateProcedureStep(me(req), req.params.id, req.params.stepId, req.body) })));
  router.patch('/:id/complete', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_COMPLETED', message: 'Report submitted; awaiting office acceptance.', data: await service.completeJob(me(req), req.params.id, req.body) })));
  router.post('/:id/out-of-warranty', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'OUT_OF_WARRANTY', message: 'Switched to a paid repair.', data: await service.markOutOfWarranty(me(req), req.params.id, req.body) })));
  router.post('/:id/extension', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'EXTENSION_REQUESTED', message: 'Extension request sent to the office.', data: await service.requestExtension(me(req), req.params.id, req.body) })));
  router.post('/:id/follow-up', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'FOLLOW_UP_REQUESTED', message: 'Follow-up visit recorded.', data: await service.requestFollowUp(me(req), req.params.id, req.body) })));
  return router;
}

// GET/PATCH /technician/profile: khu vực làm việc của chính thợ; PATCH /technician/profile/availability: bật / tắt nhận việc.
export function createTechnicianProfileRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED));
  const me = (req) => req.auth.account.user_id;
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_PROFILE_RETRIEVED', message: 'Technician profile retrieved.', data: await service.getWorkArea(me(req)) })));
  router.patch('/availability', requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'AVAILABILITY_UPDATED', message: 'Job availability updated.', data: await service.updateAvailability(me(req), req.body) })));
  router.patch('/', requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_PROFILE_UPDATED', message: 'Work area updated.', data: await service.updateWorkArea(me(req), req.body) })));
  return router;
}
