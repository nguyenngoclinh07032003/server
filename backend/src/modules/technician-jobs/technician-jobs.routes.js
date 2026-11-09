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
    success(res, { code: 'MATERIALS_RETRIEVED', message: 'Đã tải danh mục vật tư.', data: await service.listMaterials() })));
  router.get('/open-requests', asyncHandler(async (req, res) =>
    success(res, { code: 'OPEN_REQUESTS_RETRIEVED', message: 'Đã tải danh sách việc mới chờ nhận.', data: await service.listOpenRequests(me(req)) })));
  router.post('/open-requests/:id/accept', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'OPEN_REQUEST_ACCEPTED', message: 'Đã nhận việc thành công.', data: await service.acceptOpenRequest(me(req), req.params.id) })));
  router.post('/open-requests/:id/decline', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'OPEN_REQUEST_DECLINED', message: 'Đã bỏ qua việc này.', data: await service.declineOpenRequest(me(req), req.params.id, req.body) })));
  router.put('/location', requirePermission(PERMISSIONS.LOCATION_UPDATE_OWN), asyncHandler(async (req, res) =>
    success(res, { code: 'LOCATION_UPDATED', message: 'Đã cập nhật vị trí GPS.', data: await service.updateLocation(me(req), req.body) })));
  router.get('/reviews', asyncHandler(async (req, res) =>
    success(res, { code: 'REVIEWS_RETRIEVED', message: 'Đã tải đánh giá của khách.', data: await service.listMyReviews(me(req), req.query) })));
  // Đường dẫn cố định ở trên phải đứng trước '/:id'.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'JOBS_RETRIEVED', message: 'Đã tải danh sách công việc.', data: await service.listJobs(me(req), req.query) })));
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_RETRIEVED', message: 'Đã tải chi tiết công việc.', data: await service.getJob(me(req), req.params.id) })));
  router.patch('/:id/start', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_STARTED', message: 'Đã check-in bắt đầu công việc.', data: await service.startJob(me(req), req.params.id) })));
  router.post('/:id/diagnosis', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'DIAGNOSIS_RECORDED', message: 'Đã ghi nhận chẩn đoán.', data: await service.submitDiagnosis(me(req), req.params.id, req.body) })));
  router.post('/:id/quotation', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'QUOTATION_SUBMITTED', message: 'Đã gửi báo giá cho khách hàng.', data: await service.submitQuotation(me(req), req.params.id, req.body) })));
  router.post('/:id/materials', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'MATERIAL_USAGE_RECORDED', message: 'Đã ghi nhận vật tư sử dụng.', data: await service.recordMaterialUsage(me(req), req.params.id, req.body) })));
  router.patch('/:id/travel', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'TRAVEL_STARTED', message: 'Đã bắt đầu di chuyển đến nhà khách.', data: await service.startTravel(me(req), req.params.id) })));
  router.patch('/:id/arrive', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'ARRIVED', message: 'Đã check-in tại nhà khách.', data: await service.arrive(me(req), req.params.id, req.body) })));
  router.post('/:id/remind-quote', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'QUOTE_REMINDER_SENT', message: 'Đã gửi nhắc cho khách.', data: await service.remindQuotation(me(req), req.params.id) })));
  router.post('/:id/release', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_RELEASED', message: 'Đã trả việc.', data: await service.releaseJob(me(req), req.params.id, req.body) })));
  router.post('/:id/progress', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'PROGRESS_RECORDED', message: 'Đã cập nhật tiến độ.', data: await service.addProgress(me(req), req.params.id, req.body) })));
  router.patch('/:id/materials/:usageId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_USAGE_UPDATED', message: 'Đã cập nhật vật tư.', data: await service.updateMaterialUsage(me(req), req.params.id, req.params.usageId, req.body) })));
  router.delete('/:id/materials/:usageId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_USAGE_REMOVED', message: 'Đã xóa vật tư.', data: await service.removeMaterialUsage(me(req), req.params.id, req.params.usageId) })));
  router.patch('/:id/complete', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_COMPLETED', message: 'Đã nộp biên bản, chờ văn phòng nghiệm thu.', data: await service.completeJob(me(req), req.params.id, req.body) })));
  router.post('/:id/out-of-warranty', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'OUT_OF_WARRANTY', message: 'Đã chuyển sang sửa chữa có phí.', data: await service.markOutOfWarranty(me(req), req.params.id, req.body) })));
  router.post('/:id/follow-up', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'FOLLOW_UP_REQUESTED', message: 'Đã ghi nhận hẹn tái khám.', data: await service.requestFollowUp(me(req), req.params.id, req.body) })));
  return router;
}

// GET/PATCH /technician/profile: khu vực làm việc của chính thợ (quyền chỉ vai trò thợ có).
export function createTechnicianProfileRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED));
  const me = (req) => req.auth.account.user_id;
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_PROFILE_RETRIEVED', message: 'Đã tải hồ sơ thợ.', data: await service.getWorkArea(me(req)) })));
  router.patch('/', requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_PROFILE_UPDATED', message: 'Đã cập nhật khu vực làm việc.', data: await service.updateWorkArea(me(req), req.body) })));
  return router;
}
