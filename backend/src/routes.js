import { createAdminAccountRoutes } from "./modules/admin-accounts/admin-account.routes.js";
import { createAdminAccountService } from "./modules/admin-accounts/admin-account.service.js";
import { createSessionService } from "./modules/auth/session.service.js";
import { createAuthRoutes } from "./modules/auth/auth.routes.js";
import { createAuthService } from "./modules/auth/auth.service.js";
import { createServiceCatalogRoutes } from "./modules/service-catalog/service-catalog.routes.js";
import { createServiceCatalogService } from "./modules/service-catalog/service-catalog.service.js";
import { createServiceCatalogController } from "./modules/service-catalog/service-catalog.controller.js";
import { createRoleRoutes, createPermissionRoutes } from "./modules/roles/role.routes.js";
import { createSettingsRoutes } from "./modules/admin-accounts/settings.routes.js";
import { createUsersRoutes } from "./modules/users/users.routes.js";
import { createServiceCategoryRoutes } from "./modules/service-categories/service-category.routes.js";
import { createServiceCategoryService } from "./modules/service-categories/service-category.service.js";
import { createTechnicianSpecialtyRoutes, createServiceTechnicianRoutes } from "./modules/technician-specialties/technician-specialty.routes.js";
import { createTechnicianSpecialtyService } from "./modules/technician-specialties/technician-specialty.service.js";
import { createCustomerRequestsRoutes, createCustomerAddressRoutes } from "./modules/customer-requests/customer-requests.routes.js";
import { createCustomerRequestsService } from "./modules/customer-requests/customer-requests.service.js";
import { createTechnicianJobsRoutes } from "./modules/technician-jobs/technician-jobs.routes.js";
import { createTechnicianJobsService } from "./modules/technician-jobs/technician-jobs.service.js";
import { createUploadsRoutes } from "./modules/uploads/uploads.routes.js";
import { createUploadsService } from "./modules/uploads/uploads.service.js";
import { createMenuRoutes } from "./modules/menus/menu.routes.js";
import { authenticate } from "./shared/middlewares/authenticate.js";
import { requirePermission } from "./shared/middlewares/authorize.js";
import { PERMISSIONS } from "./shared/constants/permissions.js";
import { Router } from "express";

// Gắn các tuyến xác thực và quản trị vào router API v1.
export function createRoutes(
  authService = createAuthService(),
  sessionService = createSessionService(),
  adminAccountService = createAdminAccountService(),
  serviceCatalogService = createServiceCatalogService(),
  serviceCategoryService = createServiceCategoryService(),
  technicianSpecialtyService = createTechnicianSpecialtyService(),
  customerRequestsService = createCustomerRequestsService(),
  technicianJobsService = createTechnicianJobsService(),
  uploadsService = createUploadsService(),
) {
  const router = Router();
  const serviceCatalogController = createServiceCatalogController(serviceCatalogService);
  const serviceCatalogRoutes = createServiceCatalogRoutes(serviceCatalogService, sessionService);
  const serviceCategoryRoutes = createServiceCategoryRoutes(serviceCategoryService, sessionService);

  router.get("/", (_req, res) =>
    res.status(200).json({ message: "Connected to the server." }),
  );

  // #1 Dịch vụ & danh mục: khách xem mục đang bật; nội bộ có quyền quản lý xem cả mục đã ẩn và tạo/sửa/bật tắt.
  router.use("/services", serviceCatalogRoutes);
  router.use("/service-categories", serviceCategoryRoutes);
  // App khách hàng: chỉ xem công khai.
  router.get("/customer/services", serviceCatalogController.publicList);
  router.get("/customer/services/:id", serviceCatalogController.publicDetail);
  // Thợ phù hợp với dịch vụ theo chuyên môn (ADMIN, MANAGER, OFFICE_STAFF).
  router.use("/services", createServiceTechnicianRoutes(technicianSpecialtyService, sessionService));

  // #2 Phân hệ Khách hàng tạo & quản lý đơn sửa chữa (Customer Requests - Mobile App)
  router.use(
    "/customer/requests",
    createCustomerRequestsRoutes(customerRequestsService, sessionService),
  );
  router.use(
    "/customer-requests",
    createCustomerRequestsRoutes(customerRequestsService, sessionService),
  );
  router.use(
    "/customer/addresses",
    createCustomerAddressRoutes(customerRequestsService, sessionService),
  );

  // #3 Phân hệ Thợ nhận việc & thao tác hiện trường (Technician Jobs - Mobile App)
  router.use(
    "/technician/jobs",
    createTechnicianJobsRoutes(technicianJobsService, sessionService),
  );

  // #4 Ảnh đính kèm (Khách & Thợ - Mobile App), lưu Cloudinary chế độ riêng tư
  router.use("/uploads", createUploadsRoutes(uploadsService, sessionService));

  // Tuyến Roles & Permissions (Cài đặt vai trò và quyền hạn RBAC)
  router.use("/roles", createRoleRoutes(undefined, sessionService));
  router.use("/permissions", createPermissionRoutes(undefined, sessionService));

  // Menu động: GET /menu lọc theo quyền người đăng nhập; /menu/admin/* cần menu.manage.
  router.use("/menu", createMenuRoutes(undefined, sessionService));

  // Tuyến Quản lý Nhân sự & Vị trí chức vụ (Dành cho Front-end Portal)
  router.use("/users", createUsersRoutes(sessionService));

  router.use("/auth", createAuthRoutes(authService, sessionService));
  router.use("/settings", createSettingsRoutes(adminAccountService, sessionService));
  router.use(
    "/admin/accounts",
    createAdminAccountRoutes(adminAccountService, sessionService),
  );
  // Alias cũ (deprecated) của /services và /service-categories, sẽ xóa khi FE đã chuyển sang đường dẫn mới.
  // Giữ guard cũ: mọi thao tác, kể cả xem, đều cần đăng nhập và quyền quản lý.
  const manageOnly = (code) => [authenticate(sessionService), requirePermission(code)];
  router.use(["/management/services", "/admin/services"], ...manageOnly(PERMISSIONS.SERVICE_MANAGE), serviceCatalogRoutes);
  router.use(
    ["/management/service-categories", "/admin/service-categories"],
    ...manageOnly(PERMISSIONS.CATEGORY_MANAGE),
    serviceCategoryRoutes,
  );
  router.use(
    "/admin/technicians",
    createTechnicianSpecialtyRoutes(technicianSpecialtyService, sessionService),
  );
  return router;
}
