import { createAdminAccountRoutes } from "./admin-account.routes.js";
import { createAdminAccountService } from "../services/admin-account.service.js";
import { createSessionService } from "../services/session.service.js";
import { createAuthRoutes } from "./auth.routes.js";
import { createAuthService } from "../services/auth.service.js";
import { createCustomerRoutes } from "./customer.routes.js";
import { createCustomerService } from "../services/customer.service.js";
import { createServiceRequestRoutes } from "./service-request.routes.js";
import { createServiceRequestService } from "../services/service-request.service.js";
import { createServiceRequestController } from "../controllers/service-request.controller.js";
import { createTechnicianRoutes } from "./technician.routes.js";
import { createTechnicianService } from "../services/technician.service.js";
import { createRoleRoutes, createPermissionRoutes } from "./role.routes.js";
import { createUsersRoutes } from "./users.routes.js";
import { Router } from "express";
import { createSettingsRoutes } from "./settings.routes.js";

// Gắn các tuyến xác thực và quản trị vào router API v1.
export function createRoutes(
  authService = createAuthService(),
  sessionService = createSessionService(),
  adminAccountService = createAdminAccountService(),
  customerService = createCustomerService(),
  serviceRequestService = createServiceRequestService(),
  technicianService = createTechnicianService(),
) {
  const router = Router();
  const serviceRequestController = createServiceRequestController(serviceRequestService);

  router.get("/", (_req, res) =>
    res.status(200).json({ message: "Đã kết nối đến server" }),
  );

  // #1 Public Service List (Guest Access)
  router.get("/services", serviceRequestController.listServices);

  // Tuyến Roles & Permissions (Cài đặt vai trò và quyền hạn RBAC)
  router.use("/roles", createRoleRoutes());
  router.use("/permissions", createPermissionRoutes());

  // Tuyến Users & Positions (Quản lý thành viên & chức vụ cho FE UserTable)
  router.use("/users", createUsersRoutes(sessionService));

  router.use("/auth", createAuthRoutes(authService, sessionService));
  router.use("/settings", createSettingsRoutes(adminAccountService, sessionService));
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
