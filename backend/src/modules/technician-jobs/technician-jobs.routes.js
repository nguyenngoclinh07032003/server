import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Tuyến App Thợ: chỉ TECHNICIAN đã đăng nhập; user_id luôn lấy từ phiên, không lấy từ body.
export function createTechnicianJobsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyRole('TECHNICIAN'));
  const me = (req) => req.auth.account.user_id;

  router.get('/materials', asyncHandler(async (_req, res) =>
    success(res, { code: 'MATERIALS_RETRIEVED', message: 'Đã tải danh mục vật tư.', data: await service.listMaterials() })));
  router.get('/open-requests', asyncHandler(async (req, res) =>
    success(res, { code: 'OPEN_REQUESTS_RETRIEVED', message: 'Đã tải danh sách việc mới chờ nhận.', data: await service.listOpenRequests(me(req)) })));
  router.post('/open-requests/:id/accept', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'OPEN_REQUEST_ACCEPTED', message: 'Đã nhận việc thành công.', data: await service.acceptOpenRequest(me(req), req.params.id) })));
  router.post('/open-requests/:id/decline', asyncHandler(async (req, res) =>
    success(res, { code: 'OPEN_REQUEST_DECLINED', message: 'Đã bỏ qua việc này.', data: await service.declineOpenRequest(me(req), req.params.id, req.body) })));
  router.put('/location', asyncHandler(async (req, res) =>
    success(res, { code: 'LOCATION_UPDATED', message: 'Đã cập nhật vị trí GPS.', data: await service.updateLocation(me(req), req.body) })));
  // Đường dẫn cố định phải đứng trước '/:id'.
  router.patch('/online', asyncHandler(async (req, res) =>
    success(res, { code: 'ONLINE_STATUS_UPDATED', message: 'Đã cập nhật trạng thái trực tuyến.', data: await service.setOnline(me(req), req.body) })));
  router.get('/reputation', asyncHandler(async (req, res) =>
    success(res, { code: 'REPUTATION_RETRIEVED', message: 'Đã tải điểm uy tín.', data: await service.getReputation(me(req)) })));

  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'JOBS_RETRIEVED', message: 'Đã tải danh sách công việc.', data: await service.listJobs(me(req), req.query) })));
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_RETRIEVED', message: 'Đã tải chi tiết công việc.', data: await service.getJob(me(req), req.params.id) })));
  router.patch('/:id/start', asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_STARTED', message: 'Đã check-in bắt đầu công việc.', data: await service.startJob(me(req), req.params.id) })));
  router.post('/:id/diagnosis', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'DIAGNOSIS_RECORDED', message: 'Đã ghi nhận chẩn đoán.', data: await service.submitDiagnosis(me(req), req.params.id, req.body) })));
  router.post('/:id/quotation', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'QUOTATION_SUBMITTED', message: 'Đã gửi báo giá cho khách hàng.', data: await service.submitQuotation(me(req), req.params.id, req.body) })));
  router.post('/:id/materials', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'MATERIAL_USAGE_RECORDED', message: 'Đã ghi nhận vật tư sử dụng.', data: await service.recordMaterialUsage(me(req), req.params.id, req.body) })));
  router.patch('/:id/travel', asyncHandler(async (req, res) =>
    success(res, { code: 'TRAVEL_STARTED', message: 'Đã bắt đầu di chuyển đến nhà khách.', data: await service.startTravel(me(req), req.params.id) })));
  router.patch('/:id/arrive', asyncHandler(async (req, res) =>
    success(res, { code: 'ARRIVED', message: 'Đã check-in tại nhà khách.', data: await service.arrive(me(req), req.params.id, req.body) })));
  router.post('/:id/verify-qr', asyncHandler(async (req, res) =>
    success(res, { code: 'CUSTOMER_QR_VERIFIED', message: 'Đã xác thực QR khách hàng.', data: await service.verifyCustomerQr(me(req), req.params.id, req.body) })));
  router.post('/:id/release', asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_RELEASED', message: 'Đã trả việc.', data: await service.releaseJob(me(req), req.params.id, req.body) })));
  router.post('/:id/progress', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'PROGRESS_RECORDED', message: 'Đã cập nhật tiến độ.', data: await service.addProgress(me(req), req.params.id, req.body) })));
  router.patch('/:id/materials/:usageId', asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_USAGE_UPDATED', message: 'Đã cập nhật vật tư.', data: await service.updateMaterialUsage(me(req), req.params.id, req.params.usageId, req.body) })));
  router.delete('/:id/materials/:usageId', asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_USAGE_REMOVED', message: 'Đã xóa vật tư.', data: await service.removeMaterialUsage(me(req), req.params.id, req.params.usageId) })));
  router.patch('/:id/complete', asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_COMPLETED', message: 'Đã báo hoàn thành công việc.', data: await service.completeJob(me(req), req.params.id, req.body) })));
  return router;
}
