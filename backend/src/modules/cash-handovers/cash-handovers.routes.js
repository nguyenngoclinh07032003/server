// Router: tạo nhóm tuyến Express cho luồng bàn giao tiền mặt của thợ và văn phòng.
import { Router } from 'express';
// authenticate: bắt buộc có Bearer token hợp lệ.
import { authenticate } from '../../shared/middlewares/authenticate.js';
// requireAnyPermission / requirePermission: kiểm tra quyền RBAC cho thợ và nhân viên văn phòng.
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
// PERMISSIONS, OFFICE_WORK_PERMISSIONS: hằng số mã quyền đọc/ghi việc được giao và nghiệp vụ văn phòng.
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
// asyncHandler: bắt lỗi async chuyển về errorHandler; success: trả JSON chuẩn.
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /technician/handovers — thợ xem tiền mặt đang giữ và nộp về văn phòng.
export function createTechnicianHandoverRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // canRead / canWrite: quyền xem việc được giao và quyền cập nhật hiện trường của thợ.
  const canRead = requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED);
  const canWrite = requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED);
  // me: lấy user_id của chính thợ đang đăng nhập từ req.auth.account.
  const me = (req) => req.auth.account.user_id;

  // Khai báo /pending trước để không bị hiểu là ID.
  // GET /pending: danh sách khoản tiền mặt thợ đã thu nhưng chưa lập phiếu bàn giao.
  router.get('/pending', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'PENDING_CASH_RETRIEVED', message: 'Pending cash retrieved.', data: await service.listPendingCash(me(req)) })));
  // GET /: danh sách các đợt bàn giao tiền mặt do chính thợ đã nộp.
  router.get('/', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVERS_RETRIEVED', message: 'Handovers retrieved.', data: await service.listMine(me(req), req.query) })));
  // POST /: thợ tạo đợt bàn giao mới từ mảng payment_ids trong req.body.
  router.post('/', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'HANDOVER_SUBMITTED', message: 'Cash handover submitted.', data: await service.submit(me(req), req.body) })));
  return router;
}

// /office/handovers — văn phòng (request.read.all hoặc request.manage) đối soát và xác nhận / từ chối tiền thợ nộp.
export function createOfficeHandoverRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyPermission(...OFFICE_WORK_PERMISSIONS));
  const me = (req) => req.auth.account.user_id;

  // Văn phòng xem danh sách, xem chi tiết 1 phiếu, xác nhận đã nhận đủ tiền hoặc từ chối kèm lý do.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVERS_RETRIEVED', message: 'Handovers retrieved.', data: await service.listForOffice(req.query) })));
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVER_RETRIEVED', message: 'Handover retrieved.', data: await service.getForOffice(req.params.id) })));
  router.post('/:id/confirm', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVER_CONFIRMED', message: 'Cash handover confirmed.', data: await service.confirm(me(req), req.params.id, req.body) })));
  router.post('/:id/reject', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVER_REJECTED', message: 'Cash handover rejected.', data: await service.reject(me(req), req.params.id, req.body) })));
  return router;
}
