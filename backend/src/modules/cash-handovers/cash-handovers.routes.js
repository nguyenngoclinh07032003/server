import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /technician/handovers — thợ xem tiền mặt đang giữ và nộp về văn phòng.
export function createTechnicianHandoverRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canRead = requirePermission(PERMISSIONS.REQUEST_READ_ASSIGNED);
  const canWrite = requirePermission(PERMISSIONS.VISIT_UPDATE_ASSIGNED);
  const me = (req) => req.auth.account.user_id;

  // Khai báo /pending trước để không bị hiểu là ID.
  router.get('/pending', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'PENDING_CASH_RETRIEVED', message: 'Đã lấy danh sách tiền mặt chờ bàn giao.', data: await service.listPendingCash(me(req)) })));
  // Các đợt bàn giao của thợ đang đăng nhập.
  router.get('/', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVERS_RETRIEVED', message: 'Đã lấy danh sách bàn giao tiền mặt.', data: await service.listMine(me(req), req.query) })));
  // Thợ nộp một đợt bàn giao tiền mặt.
  router.post('/', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'HANDOVER_SUBMITTED', message: 'Đã gửi bàn giao tiền mặt.', data: await service.submit(me(req), req.body) })));
  return router;
}

// /office/handovers — văn phòng (request.read.all hoặc request.manage) đối soát và xác nhận / từ chối tiền thợ nộp.
export function createOfficeHandoverRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyPermission(...OFFICE_WORK_PERMISSIONS));
  const me = (req) => req.auth.account.user_id;

  // Danh sách đợt bàn giao của mọi thợ.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVERS_RETRIEVED', message: 'Đã lấy danh sách bàn giao tiền mặt.', data: await service.listForOffice(req.query) })));
  // Chi tiết một đợt bàn giao.
  router.get('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVER_RETRIEVED', message: 'Đã lấy chi tiết bàn giao tiền mặt.', data: await service.getForOffice(req.params.id) })));
  // Xác nhận / từ chối đợt bàn giao.
  // Lưu ý: chỉ cần một trong OFFICE_WORK_PERMISSIONS, không bắt riêng request.manage như receivables.
  router.post('/:id/confirm', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVER_CONFIRMED', message: 'Đã xác nhận bàn giao tiền mặt.', data: await service.confirm(me(req), req.params.id, req.body) })));
  router.post('/:id/reject', asyncHandler(async (req, res) =>
    success(res, { code: 'HANDOVER_REJECTED', message: 'Đã từ chối bàn giao tiền mặt.', data: await service.reject(me(req), req.params.id, req.body) })));
  return router;
}
