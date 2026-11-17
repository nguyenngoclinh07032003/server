import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createCustomerRequestsController } from './customer-requests.controller.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

export function createCustomerRequestsRoutes(service, sessionService) {
  const router = Router();
  const controller = createCustomerRequestsController(service);

  router.use(authenticate(sessionService));
  const canRead = requirePermission(PERMISSIONS.REQUEST_READ_OWN);
  const canWrite = requirePermission(PERMISSIONS.REQUEST_CREATE_OWN);

  router.post('/', canWrite, controller.create);
  router.post('/quote-preview', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'QUOTE_PREVIEW', message: 'Price preview calculated.', data: await service.quotePreview(req.auth.account.user_id, req.body) })));
  router.get('/', canRead, controller.list);
  router.get('/:id', canRead, controller.detail);
  router.patch('/:id', canWrite, asyncHandler(async (req, res) =>
    success(res, { code: 'REQUEST_UPDATED', message: 'Request updated.', data: await service.updatePendingRequest(req.auth.account.user_id, req.params.id, req.body) })));
  router.get('/:id/tracking', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'TRACKING_RETRIEVED', message: 'Technician and tracking information retrieved.', data: await service.getTracking(req.auth.account.user_id, req.params.id) })));
  router.patch('/:id/cancel', canWrite, controller.cancel);
  router.post('/:id/quotation-decision', canWrite, controller.decideQuotation);
  router.post('/:id/review', canWrite, controller.submitReview);
  router.get('/:id/warranty-eligibility', canRead, asyncHandler(async (req, res) =>
    success(res, { code: 'WARRANTY_ELIGIBILITY_RETRIEVED', message: 'Warranty eligibility retrieved.', data: await service.getWarrantyEligibility(req.auth.account.user_id, req.params.id) })));
  router.post('/:id/warranty', canWrite, asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'WARRANTY_REQUESTED', message: 'Warranty request submitted.', data: await service.requestWarranty(req.auth.account.user_id, req.params.id, req.body) })));

  return router;
}

// Sổ địa chỉ khách hàng dùng cho bước đặt lịch trên App.
export function createCustomerAddressRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requirePermission(PERMISSIONS.ADDRESS_MANAGE_OWN));
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'ADDRESSES_RETRIEVED', message: 'Address book retrieved.', data: await service.listAddresses(req.auth.account.user_id) })));
  router.post('/', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'ADDRESS_CREATED', message: 'Address added.', data: await service.addAddress(req.auth.account.user_id, req.body) })));
  router.patch('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'ADDRESS_UPDATED', message: 'Address updated.', data: await service.updateAddress(req.auth.account.user_id, req.params.id, req.body) })));
  router.delete('/:id', asyncHandler(async (req, res) =>
    success(res, { code: 'ADDRESS_DELETED', message: 'Address deleted.', data: await service.deleteAddress(req.auth.account.user_id, req.params.id) })));
  return router;
}
