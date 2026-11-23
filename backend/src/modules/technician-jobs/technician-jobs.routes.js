// Router của Express: đối tượng gom các đường dẫn API (URL) và hàm xử lý tương ứng.
import { Router } from 'express';
// Middleware kiểm tra đăng nhập: đọc access token ở header Authorization, hợp lệ thì gắn req.auth (ai đang gọi).
import { authenticate } from '../../shared/middlewares/authenticate.js';
// Middleware kiểm tra quyền: tài khoản phải có đúng mã quyền mới được đi tiếp, không thì trả 403.
import { requirePermission } from '../../shared/middlewares/authorize.js';
// Danh sách mã quyền dùng chung toàn hệ thống (vd. visit.update.assigned = thao tác việc được giao).
import { PERMISSIONS } from '../../shared/constants/permissions.js';
// Bọc hàm async: nếu service ném lỗi thì chuyển lỗi về error-handler chung (không làm sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';

// Tuyến App Thợ: đọc cần request.read.assigned, ghi cần visit.update.assigned, GPS cần location.update.own.
// user_id luôn lấy từ phiên, không lấy từ body; service kiểm tra phân công của chính thợ đó.
// routes.js gắn bộ đường dẫn này ở /api/v1/technician/jobs.
export function createTechnicianJobsRoutes(service, sessionService) {
  // Tạo một router rỗng để gắn các API của app Thợ bên dưới.
  const router = Router();
  // Mọi API bên dưới đều bắt buộc đăng nhập; chưa đăng nhập hoặc token hết hạn -> 401.
  router.use(authenticate(sessionService));
  // Mọi API bên dưới đều cần quyền "xem việc được giao" (request.read.assigned).
  router.use(requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED));
  // canWrite: chỉ cho người có quyền "thao tác việc được giao" (thợ) đi tiếp; gắn vào các API ghi dữ liệu.
  const canWrite = requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED);
  // me(req): lấy id tài khoản thợ đang đăng nhập từ token (không tin id do app gửi lên, chống giả danh thợ khác).
  const me = (req) => req.auth.account.user_id;

  // GET /technician/jobs/materials: danh mục vật tư chuẩn để thợ chọn khi ghi vật tư / lập báo giá.
  router.get('/materials', asyncHandler(async (_req, res) =>
    success(res, { code: 'MATERIALS_RETRIEVED', message: 'Materials retrieved.', data: await service.listMaterials() })));
  // GET /open-requests: "chợ việc" — các đơn đang mở chờ thợ tự nhận (đã lọc theo chuyên môn, ẩn đơn thợ đã bỏ qua).
  router.get('/open-requests', asyncHandler(async (req, res) =>
    success(res, { code: 'OPEN_REQUESTS_RETRIEVED', message: 'Open jobs retrieved.', data: await service.listOpenRequests(me(req)) })));
  // POST /open-requests/:id/accept: thợ bấm "Nhận việc"; :id ở đây là mã ĐƠN (request_id). Trả 201 vì tạo phân công mới.
  router.post('/open-requests/:id/accept', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'OPEN_REQUEST_ACCEPTED', message: 'Job accepted.', data: await service.acceptOpenRequest(me(req), req.params.id) })));
  // POST /open-requests/:id/decline: thợ bỏ qua đơn đang mở; đơn đó không hiện lại cho thợ này nữa.
  router.post('/open-requests/:id/decline', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'OPEN_REQUEST_DECLINED', message: 'Job skipped.', data: await service.declineOpenRequest(me(req), req.params.id, req.body) })));
  // PUT /location: app gửi vị trí GPS của thợ; cần quyền riêng "cập nhật vị trí của chính mình" (location.update.own).
  router.put('/location', requirePermission(PERMISSIONS.LOCATION_UPDATE_OWN), asyncHandler(async (req, res) =>
    success(res, { code: 'LOCATION_UPDATED', message: 'GPS location updated.', data: await service.updateLocation(me(req), req.body) })));
  // GET /reviews: đánh giá khách dành cho thợ (sao trung bình, % hài lòng, danh sách nhận xét, có phân trang).
  router.get('/reviews', asyncHandler(async (req, res) =>
    success(res, { code: 'REVIEWS_RETRIEVED', message: 'Customer reviews retrieved.', data: await service.listMyReviews(me(req), req.query) })));
  // Đường dẫn cố định ở trên phải đứng trước '/:id'.
  // GET /technician/jobs: danh sách việc của thợ (lọc trạng thái, tìm mã đơn, khoảng ngày, phân trang qua req.query).
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'JOBS_RETRIEVED', message: 'Jobs retrieved.', data: await service.listJobs(me(req), req.query) })));
  // GET /:id: chi tiết một việc; từ đây trở xuống :id là mã PHÂN CÔNG (assignment_id), service kiểm tra đúng việc của thợ.
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_RETRIEVED', message: 'Job details retrieved.', data: await service.getJob(me(req), req.params.id) })));
  // PATCH /:id/start: bắt đầu làm việc (chỉ được sau khi đã check-in bằng /arrive).
  router.patch('/:id/start', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_STARTED', message: 'Checked in and job started.', data: await service.startJob(me(req), req.params.id) })));
  // POST /:id/diagnosis: thợ ghi chẩn đoán (triệu chứng, nguyên nhân, đề xuất); có thể báo "cần báo giá phát sinh".
  router.post('/:id/diagnosis', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'DIAGNOSIS_RECORDED', message: 'Diagnosis recorded.', data: await service.submitDiagnosis(me(req), req.params.id, req.body) })));
  // PATCH /:id/diagnosis/:diagnosisId: sửa nội dung một bản chẩn đoán đã ghi (:diagnosisId = mã bản chẩn đoán).
  router.patch('/:id/diagnosis/:diagnosisId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'DIAGNOSIS_UPDATED', message: 'Diagnosis updated.', data: await service.updateDiagnosis(me(req), req.params.id, req.params.diagnosisId, req.body) })));
  // POST /:id/quotation: thợ lập và gửi báo giá cho khách duyệt (trước khi đi hoặc báo giá phát sinh sau check-in).
  router.post('/:id/quotation', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'QUOTATION_SUBMITTED', message: 'Quotation sent to the customer.', data: await service.submitQuotation(me(req), req.params.id, req.body) })));
  // POST /:id/materials: ghi vật tư / linh kiện thợ đã dùng thực tế cho việc này.
  router.post('/:id/materials', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'MATERIAL_USAGE_RECORDED', message: 'Material usage recorded.', data: await service.recordMaterialUsage(me(req), req.params.id, req.body) })));
  // PATCH /:id/travel: thợ bấm "Xuất phát" đến nhà khách (khách nhận thông báo "thợ đang đến").
  router.patch('/:id/travel', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'TRAVEL_STARTED', message: 'Travel to the customer started.', data: await service.startTravel(me(req), req.params.id) })));
  // PATCH /:id/arrive: check-in tại nhà khách (gửi tọa độ GPS; server kiểm tra bán kính, tính trễ hẹn).
  router.patch('/:id/arrive', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'ARRIVED', message: 'Checked in at the customer location.', data: await service.arrive(me(req), req.params.id, req.body) })));
  // POST /:id/remind-quote: nhắc khách duyệt báo giá đang chờ (tối đa 1 lần mỗi 10 phút).
  router.post('/:id/remind-quote', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'QUOTE_REMINDER_SENT', message: 'Reminder sent to the customer.', data: await service.remindQuotation(me(req), req.params.id) })));
  // POST /:id/release: thợ trả việc đã nhận (kèm lý do); đơn được mở lại cho thợ khác.
  router.post('/:id/release', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_RELEASED', message: 'Job released.', data: await service.releaseJob(me(req), req.params.id, req.body) })));
  // POST /:id/progress: cập nhật % tiến độ hoặc thêm ghi chú sửa chữa trong lúc làm.
  router.post('/:id/progress', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'PROGRESS_RECORDED', message: 'Progress updated.', data: await service.addProgress(me(req), req.params.id, req.body) })));
  // PATCH /:id/progress/:progressId: sửa nội dung một ghi chú tiến độ (:progressId = mã dòng tiến độ).
  router.patch('/:id/progress/:progressId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PROGRESS_UPDATED', message: 'Progress note updated.', data: await service.updateProgress(me(req), req.params.id, req.params.progressId, req.body) })));
  // DELETE /:id/progress/:progressId: xóa một ghi chú tiến độ ghi nhầm.
  router.delete('/:id/progress/:progressId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PROGRESS_REMOVED', message: 'Progress note removed.', data: await service.removeProgress(me(req), req.params.id, req.params.progressId) })));
  // PATCH /:id/materials/:usageId: sửa số lượng / ghi chú một dòng vật tư đã ghi (:usageId = mã dòng vật tư).
  router.patch('/:id/materials/:usageId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_USAGE_UPDATED', message: 'Material usage updated.', data: await service.updateMaterialUsage(me(req), req.params.id, req.params.usageId, req.body) })));
  // DELETE /:id/materials/:usageId: xóa một dòng vật tư ghi nhầm.
  router.delete('/:id/materials/:usageId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'MATERIAL_USAGE_REMOVED', message: 'Material usage removed.', data: await service.removeMaterialUsage(me(req), req.params.id, req.params.usageId) })));
  // Ảnh biên lai cho linh kiện mua ngoài (dòng báo giá đã được khách duyệt).
  // :itemId = mã dòng báo giá cần gắn biên lai; body chứa attachment_id của ảnh đã tải lên.
  router.patch('/:id/quotation-items/:itemId/receipt', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'RECEIPT_ATTACHED', message: 'Receipt attached.', data: await service.attachReceipt(me(req), req.params.id, req.params.itemId, req.body) })));
  // GET /:id/procedure: các bước thực hiện (checklist thi công) của việc này.
  router.get('/:id/procedure', asyncHandler(async (req, res) =>
    success(res, { code: 'PROCEDURE_RETRIEVED', message: 'Job procedure retrieved.', data: await service.getProcedure(me(req), req.params.id) })));
  // PATCH /:id/procedure/:stepId: thợ đánh dấu một bước là xong / bỏ qua / làm lại (:stepId = mã bước).
  router.patch('/:id/procedure/:stepId', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'PROCEDURE_STEP_UPDATED', message: 'Procedure step updated.', data: await service.updateProcedureStep(me(req), req.params.id, req.params.stepId, req.body) })));
  // PATCH /:id/complete: thợ nộp biên bản hoàn thành (có thể kèm "đã thu tiền mặt").
  router.patch('/:id/complete', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'JOB_COMPLETED', message: 'Report submitted; awaiting office acceptance.', data: await service.completeJob(me(req), req.params.id, req.body) })));
  // POST /:id/out-of-warranty: đơn bảo hành nhưng hỏng ngoài phạm vi bảo hành -> chuyển thành sửa có phí.
  router.post('/:id/out-of-warranty', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'OUT_OF_WARRANTY', message: 'Switched to a paid repair.', data: await service.markOutOfWarranty(me(req), req.params.id, req.body) })));
  // POST /:id/extension: đang sửa mà không kịp giờ -> đề nghị gia hạn, chờ văn phòng duyệt (201 = tạo đề nghị mới).
  router.post('/:id/extension', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'EXTENSION_REQUESTED', message: 'Extension request sent to the office.', data: await service.requestExtension(me(req), req.params.id, req.body) })));
  // POST /:id/follow-up: chưa sửa xong (chờ linh kiện...) -> ghi lý do hẹn tái khám, báo khách.
  router.post('/:id/follow-up', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'FOLLOW_UP_REQUESTED', message: 'Follow-up visit recorded.', data: await service.requestFollowUp(me(req), req.params.id, req.body) })));
  // Trả router để routes.js gắn vào /technician/jobs.
  return router;
}

// GET/PATCH /technician/profile: khu vực làm việc của chính thợ; PATCH /technician/profile/availability: bật / tắt nhận việc.
export function createTechnicianProfileRoutes(service, sessionService) {
  // Router rỗng cho các API hồ sơ làm việc của thợ.
  const router = Router();
  // Bắt buộc đăng nhập cho mọi API bên dưới.
  router.use(authenticate(sessionService));
  // Bắt buộc quyền "xem việc được giao" để xem hồ sơ làm việc.
  router.use(requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED));
  // me(req): id tài khoản thợ lấy từ token, để thợ chỉ xem / sửa hồ sơ của chính mình.
  const me = (req) => req.auth.account.user_id;
  // GET /technician/profile: khu vực làm việc, trạng thái bật / tắt nhận việc và chuyên môn của thợ.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_PROFILE_RETRIEVED', message: 'Technician profile retrieved.', data: await service.getWorkArea(me(req)) })));
  // PATCH /availability: thợ bật / tắt nhận việc; cần quyền ghi visit.update.assigned (chỉ thợ có).
  router.patch('/availability', requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'AVAILABILITY_UPDATED', message: 'Job availability updated.', data: await service.updateAvailability(me(req), req.body) })));
  // PATCH /technician/profile: thợ sửa khu vực làm việc (work_area).
  router.patch('/', requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED), asyncHandler(async (req, res) =>
    success(res, { code: 'TECHNICIAN_PROFILE_UPDATED', message: 'Work area updated.', data: await service.updateWorkArea(me(req), req.body) })));
  // Trả router để routes.js gắn vào /technician/profile.
  return router;
}
