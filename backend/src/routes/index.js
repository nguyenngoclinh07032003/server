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
import { Router } from "express";
import { createSettingsRoutes } from "./settings.routes.js";
import { createUsersRoutes } from "./users.routes.js";
import { createServiceCategoryRoutes } from "./service-category.routes.js";
import { createServiceCategoryService } from "../services/service-category.service.js";
import { createTechnicianSpecialtyRoutes } from "./technician-specialty.routes.js";
import { createTechnicianSpecialtyService } from "../services/technician-specialty.service.js";

// Gắn các tuyến xác thực và quản trị vào router API v1.
export function createRoutes(
  authService = createAuthService(),
  sessionService = createSessionService(),
  adminAccountService = createAdminAccountService(),
  customerService = createCustomerService(),
  serviceRequestService = createServiceRequestService(),
  technicianService = createTechnicianService(),
  serviceCategoryService = createServiceCategoryService(),
  technicianSpecialtyService = createTechnicianSpecialtyService(),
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

  // Tuyến Quản lý Nhân sự & Vị trí chức vụ (Dành cho Front-end Portal)
  router.use("/users", createUsersRoutes(sessionService));

  router.use("/auth", createAuthRoutes(authService, sessionService));
  router.use("/settings", createSettingsRoutes(adminAccountService, sessionService));
  router.use(
    "/admin/accounts",
    createAdminAccountRoutes(adminAccountService, sessionService),
  );
  // Tuyến Quản lý Danh mục Dịch vụ (Khánh)
  router.use(
    "/admin/service-categories",
    createServiceCategoryRoutes(serviceCategoryService, sessionService),
  );
  // Tuyến Quản lý Chuyên môn Thợ Kỹ thuật (Khánh)
  router.use(
    "/admin/technicians",
    createTechnicianSpecialtyRoutes(technicianSpecialtyService, sessionService),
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
