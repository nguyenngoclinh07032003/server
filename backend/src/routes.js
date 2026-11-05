import { createAdminAccountRoutes } from "./modules/admin-accounts/admin-account.routes.js";
import { createAdminAccountService } from "./modules/admin-accounts/admin-account.service.js";
import { createSessionService } from "./modules/auth/session.service.js";
import { createAuthRoutes } from "./modules/auth/auth.routes.js";
import { createAuthService } from "./modules/auth/auth.service.js";
import { createServiceCatalogRoutes } from "./modules/service-catalog/service-catalog.routes.js";
import { createServiceCatalogService } from "./modules/service-catalog/service-catalog.service.js";
import { createServiceCatalogController } from "./modules/service-catalog/service-catalog.controller.js";
import { createRoleRoutes, createPermissionRoutes } from "./modules/roles/role.routes.js";
import { Router } from "express";
import { createSettingsRoutes } from "./modules/admin-accounts/settings.routes.js";
import { createUsersRoutes } from "./modules/users/users.routes.js";
import { createServiceCategoryRoutes } from "./modules/service-categories/service-category.routes.js";
import { createServiceCategoryService } from "./modules/service-categories/service-category.service.js";
import { createTechnicianSpecialtyRoutes } from "./modules/technician-specialties/technician-specialty.routes.js";
import { createTechnicianSpecialtyService } from "./modules/technician-specialties/technician-specialty.service.js";

// Gắn các tuyến xác thực và quản trị vào router API v1.
export function createRoutes(
  authService = createAuthService(),
  sessionService = createSessionService(),
  adminAccountService = createAdminAccountService(),
  serviceCatalogService = createServiceCatalogService(),
  serviceCategoryService = createServiceCategoryService(),
  technicianSpecialtyService = createTechnicianSpecialtyService(),
) {
  const router = Router();
  const serviceCatalogController = createServiceCatalogController(serviceCatalogService);

  router.get("/", (_req, res) =>
    res.status(200).json({ message: "Đã kết nối đến server" }),
  );

  // #1 Public Service List (Guest Access)
  router.get("/services", serviceCatalogController.publicList);
  router.get("/customer/services", serviceCatalogController.publicList);
  router.get("/services/:id", serviceCatalogController.publicDetail);
  router.get("/customer/services/:id", serviceCatalogController.publicDetail);

  // Tuyến Roles & Permissions (Cài đặt vai trò và quyền hạn RBAC)
  router.use("/roles", createRoleRoutes(undefined, sessionService));
  router.use("/permissions", createPermissionRoutes(undefined, sessionService));

  // Tuyến Quản lý Nhân sự & Vị trí chức vụ (Dành cho Front-end Portal)
  router.use("/users", createUsersRoutes(sessionService));

  router.use("/auth", createAuthRoutes(authService, sessionService));
  router.use("/settings", createSettingsRoutes(adminAccountService, sessionService));
  router.use(
    "/admin/accounts",
    createAdminAccountRoutes(adminAccountService, sessionService),
  );
  router.use(
    "/admin/services",
    createServiceCatalogRoutes(serviceCatalogService, sessionService),
  );
  router.use(
    "/admin/service-categories",
    createServiceCategoryRoutes(serviceCategoryService, sessionService),
  );
  router.use(
    "/admin/technicians",
    createTechnicianSpecialtyRoutes(technicianSpecialtyService, sessionService),
  );
  return router;
}
