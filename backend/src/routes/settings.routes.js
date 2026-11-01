import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { requireAnyRole } from '../middlewares/authorize.js';
import { createAdminAccountController } from '../controllers/admin-account.controller.js';

export function createSettingsRoutes(accountService, sessionService) {
  const router = Router();
  const controller = createAdminAccountController(accountService, sessionService);
  router.get('/roles', authenticate(sessionService),
    requireAnyRole('ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN'), controller.roles);
  return router;
}
