import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission } from '../../shared/middlewares/authorize.js';
import { OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests — bước văn phòng: hàng chờ, nghiệm thu, thẩm định bảo hành, duyệt gia hạn.
// Quyền: một trong OFFICE_WORK_PERMISSIONS (request.read.all hoặc request.manage) là đủ.
export function createOfficeReviewsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  // Gắn quyền ở từng route, không ở router.use: router dùng chung tiền tố /office/requests, router.use sẽ chặn
  // nhầm route của router khác cùng tiền tố (vd giao thợ chỉ cho request.manage).
  const canManage = requireAnyPermission(...OFFICE_WORK_PERMISSIONS);
  // Id nhân viên đang đăng nhập (lấy từ token).
  const me = (req) => req.auth.account.user_id;

  // Hàng chờ văn phòng (lọc theo ?status=, phân trang).
  router.get('/', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'OFFICE_QUEUE_RETRIEVED', message: 'Đã lấy danh sách việc chờ xử lý.', data: await service.listQueue(req.query) })));
  // Đặt trước mọi GET /:id (router office-requests mount sau) để 'extensions' không bị hiểu là request_id.
  router.get('/extensions', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'EXTENSIONS_RETRIEVED', message: 'Đã lấy danh sách yêu cầu gia hạn.', data: await service.listExtensions(req.query) })));
  // Duyệt / từ chối đề nghị gia hạn lượt đến.
  router.post('/:id/extension-decision', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'EXTENSION_DECIDED', message: 'Đã ghi nhận quyết định gia hạn.', data: await service.decideExtension(me(req), req.params.id, req.body) })));
  // Nghiệm thu đạt -> đơn COMPLETED.
  router.post('/:id/acceptance', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'ACCEPTANCE_APPROVED', message: 'Đã nghiệm thu đơn.', data: await service.decideAcceptance(me(req), req.params.id, req.body) })));
  // Thẩm định yêu cầu bảo hành (duyệt / từ chối).
  router.post('/:id/warranty-decision', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'WARRANTY_DECIDED', message: 'Đã ghi nhận quyết định bảo hành.', data: await service.decideWarranty(me(req), req.params.id, req.body) })));
  return router;
}
