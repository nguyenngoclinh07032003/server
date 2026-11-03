import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
import { createAdminAccountController } from './admin-account.controller.js';

export function createSettingsRoutes(accountService, sessionService) {
  const router = Router();
  const controller = createAdminAccountController(accountService, sessionService);
  router.get('/roles', authenticate(sessionService),
    requireAnyRole('ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN'), controller.roles);
  return router;
}
