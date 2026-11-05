import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
import { createCustomerRequestsController } from './customer-requests.controller.js';

export function createCustomerRequestsRoutes(service, sessionService) {
  const router = Router();
  const controller = createCustomerRequestsController(service);

  router.use(authenticate(sessionService));
  router.use(requireAnyRole('CUSTOMER', 'ADMIN'));

  router.post('/', controller.create);
  router.get('/', controller.list);
  router.get('/:id', controller.detail);
  router.patch('/:id/cancel', controller.cancel);

  return router;
}
