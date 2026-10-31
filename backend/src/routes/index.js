import { createAdminAccountRoutes } from "./admin-account.routes.js";
import { createAdminAccountService } from "../services/admin-account.service.js";
import { createSessionService } from "../services/session.service.js";
import { createAuthRoutes } from "./auth.routes.js";
import { createAuthService } from "../services/auth.service.js";
import { Router } from "express";

// Gắn các tuyến xác thực và quản trị vào router API v1.
export function createRoutes(
  authService = createAuthService(),
  sessionService = createSessionService(),
  adminAccountService = createAdminAccountService(),
) {
  const router = Router();
  router.get("/", (_req, res) =>
    res.json({ message: "Đã kết nối đến server" }),
  );
  router.use("/auth", createAuthRoutes(authService, sessionService));
  router.use(
    "/admin/accounts",
    createAdminAccountRoutes(adminAccountService, sessionService),
  );
  // Mount createServiceRequestRoutes trước createCustomerRoutes để /customer/services công khai không bị chặn bởi authenticate
  router.use(
    "/customer",
    createServiceRequestRoutes(serviceRequestService, sessionService),
  );
  router.use(
    "/customer",
    createCustomerRoutes(customerService, sessionService),
  );
  router.use(
    "/technician",
    createTechnicianRoutes(technicianService, sessionService),
  );
  return router;
}
