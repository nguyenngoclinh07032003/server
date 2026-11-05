import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
import { createCustomerRequestsController } from './customer-requests.controller.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

export function createCustomerRequestsRoutes(service, sessionService) {
  const router = Router();
  const controller = createCustomerRequestsController(service);

  router.use(authenticate(sessionService));
  router.use(requireAnyRole('CUSTOMER', 'ADMIN'));

  router.post('/', controller.create);
  router.get('/', controller.list);
  router.get('/:id', controller.detail);
  router.patch('/:id/cancel', controller.cancel);
  router.post('/:id/quotation-decision', controller.decideQuotation);
  router.post('/:id/review', controller.submitReview);

  return router;
}

// Sổ địa chỉ khách hàng dùng cho bước đặt lịch trên App.
export function createCustomerAddressRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyRole('CUSTOMER'));
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'ADDRESSES_RETRIEVED', message: 'Đã tải sổ địa chỉ.', data: await service.listAddresses(req.auth.account.user_id) })));
  router.post('/', asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'ADDRESS_CREATED', message: 'Đã thêm địa chỉ.', data: await service.addAddress(req.auth.account.user_id, req.body) })));
  return router;
}
