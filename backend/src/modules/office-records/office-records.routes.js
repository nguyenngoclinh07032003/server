import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission } from '../../shared/middlewares/authorize.js';
import { OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/requests/:id/acceptance-records, /office/requests/:id/invoices — văn phòng (request.read.all hoặc request.manage)
// ghi biên bản nghiệm thu và hóa đơn chứng từ cho đơn đã sửa xong.
export function createOfficeRecordsRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canManage = requireAnyPermission(...OFFICE_WORK_PERMISSIONS);
  // Id nhân viên đang đăng nhập (lấy từ token).
  const me = (req) => req.auth.account.user_id;

  // Biên bản nghiệm thu: xem danh sách, tạo mới, sửa.
  router.get('/:id/acceptance-records', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'ACCEPTANCE_RECORDS_RETRIEVED', message: 'Acceptance records retrieved.', data: await service.listAcceptances(req.params.id) })));
  router.post('/:id/acceptance-records', canManage, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'ACCEPTANCE_RECORD_CREATED', message: 'Acceptance record created.', data: await service.createAcceptance(me(req), req.params.id, req.body) })));
  router.patch('/:id/acceptance-records/:recordId', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'ACCEPTANCE_RECORD_UPDATED', message: 'Acceptance record updated.', data: await service.updateAcceptance(req.params.id, req.params.recordId, req.body) })));

  // Hóa đơn chứng từ: xem danh sách, tạo mới, sửa / đổi trạng thái.
  router.get('/:id/invoices', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'INVOICES_RETRIEVED', message: 'Invoices retrieved.', data: await service.listInvoices(req.params.id) })));
  router.post('/:id/invoices', canManage, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'INVOICE_CREATED', message: 'Invoice created.', data: await service.createInvoice(me(req), req.params.id, req.body) })));
  router.patch('/:id/invoices/:invoiceId', canManage, asyncHandler(async (req, res) =>
    success(res, { code: 'INVOICE_UPDATED', message: 'Invoice updated.', data: await service.updateInvoice(req.params.id, req.params.invoiceId, req.body) })));
  return router;
}
