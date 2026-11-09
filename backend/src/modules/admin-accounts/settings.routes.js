import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requirePermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createAdminAccountController } from './admin-account.controller.js';

export function createSettingsRoutes(accountService, sessionService) {
  const router = Router();
  const controller = createAdminAccountController(accountService, sessionService);
  router.get('/roles', authenticate(sessionService),
    requirePermission(PERMISSIONS.ROLE_READ), controller.roles);
  return router;
}
