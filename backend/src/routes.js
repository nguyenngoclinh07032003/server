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
import { createTechnicianJobsRoutes, createTechnicianProfileRoutes } from "./modules/technician-jobs/technician-jobs.routes.js";
import { createTechnicianJobsService } from "./modules/technician-jobs/technician-jobs.service.js";
import { createUploadsRoutes } from "./modules/uploads/uploads.routes.js";
import { createUploadsService } from "./modules/uploads/uploads.service.js";
import { createNotificationsRoutes } from "./modules/notifications/notifications.routes.js";
import { createNotificationsService } from "./modules/notifications/notifications.service.js";
import { createLoyaltyRoutes, createVoucherRoutes } from "./modules/loyalty/loyalty.routes.js";
import { createLoyaltyService } from "./modules/loyalty/loyalty.service.js";
import { createMenuRoutes } from "./modules/menus/menu.routes.js";
import { createCustomerBillingRoutes, createTechnicianBillingRoutes, createOfficePaymentRoutes } from "./modules/billing/billing.routes.js";
import { createPaymentWebhookRoutes } from "./modules/billing/payments.routes.js";
import { createBillingService } from "./modules/billing/billing.service.js";
import { createOfficeReviewsRoutes } from "./modules/office-reviews/office-reviews.routes.js";
import { createOfficeReviewsService } from "./modules/office-reviews/office-reviews.service.js";
import { createLocationsRoutes } from "./modules/locations/locations.routes.js";
import { createPublicMaterialsRoutes, createOfficeMaterialsRoutes } from "./modules/materials/materials.routes.js";
import { createMaterialsService } from "./modules/materials/materials.service.js";
import { createAppConfigRoutes } from "./modules/app-config/app-config.routes.js";
import { createServiceReviewsRoutes } from "./modules/service-reviews/service-reviews.routes.js";
import { createDispatchRoutes } from "./modules/dispatch/dispatch.routes.js";
import { createDispatchService } from "./modules/dispatch/dispatch.service.js";
import { createOfficeRequestsRoutes } from "./modules/office-requests/office-requests.routes.js";
import { createOfficeRequestsService } from "./modules/office-requests/office-requests.service.js";
import { createReportsRoutes } from "./modules/reports/reports.routes.js";
import { createReportsService } from "./modules/reports/reports.service.js";
import { createActivityLogRoutes } from "./modules/activity-logs/activity-log.routes.js";
import { createActivityLogService } from "./modules/activity-logs/activity-log.service.js";
import { createDashboardRoutes } from "./modules/dashboard/dashboard.routes.js";
import { createDashboardService } from "./modules/dashboard/dashboard.service.js";
import { createOfficeRecordsRoutes } from "./modules/office-records/office-records.routes.js";
import { createOfficeRecordsService } from "./modules/office-records/office-records.service.js";
import { createMaterialWarrantiesRoutes } from "./modules/material-warranties/material-warranties.routes.js";
import { createMaterialWarrantiesService } from "./modules/material-warranties/material-warranties.service.js";
import { createOfficeWarrantiesRoutes } from "./modules/office-warranties/office-warranties.routes.js";
import { createOfficeWarrantiesService } from "./modules/office-warranties/office-warranties.service.js";
import { createTechnicianHandoverRoutes, createOfficeHandoverRoutes } from "./modules/cash-handovers/cash-handovers.routes.js";
import { createCashHandoversService } from "./modules/cash-handovers/cash-handovers.service.js";
import { createOfficeShiftRoutes, createTechnicianScheduleRoutes } from "./modules/technician-shifts/technician-shifts.routes.js";
import { createTechnicianShiftsService } from "./modules/technician-shifts/technician-shifts.service.js";
import {
  createAttendancePeriodRoutes, createAttendanceRoutes, createShiftRoutes, createViolationRoutes,
} from "./modules/attendance/attendance.routes.js";
import { createWorkShiftsService } from "./modules/attendance/work-shifts.service.js";
import { createPeriodsViolationsService } from "./modules/attendance/periods-violations.service.js";
import { createDispatchSettingsRoutes } from "./modules/system-settings/system-settings.routes.js";
import { createSystemSettingsService } from "./modules/system-settings/system-settings.service.js";
import { createAttendanceService } from "./modules/attendance/attendance.service.js";
import { createLeavesService } from "./modules/attendance/leaves.service.js";
import { createLeaveRoutes } from "./modules/attendance/leaves.routes.js";
import { createHolidaysService } from "./modules/holidays/holidays.service.js";
import { createHolidayRoutes, createPublicHolidayRoutes } from "./modules/holidays/holidays.routes.js";
import { createSalaryConfigRoutes } from "./modules/salaries/salary-config.routes.js";
import { createSalaryConfigService } from "./modules/salaries/salary-config.service.js";
import { createFollowUpVisitRoutes } from "./modules/follow-up-visits/follow-up-visits.routes.js";
import { createFollowUpVisitsService } from "./modules/follow-up-visits/follow-up-visits.service.js";
import { createReceivablesRoutes } from "./modules/receivables/receivables.routes.js";
import { createReceivablesService } from "./modules/receivables/receivables.service.js";
import { authenticate } from "./shared/middlewares/authenticate.js";
import { requireAnyPermission, requirePermission } from "./shared/middlewares/authorize.js";
import { PERMISSIONS } from "./shared/constants/permissions.js";
import { Router } from "express";

// Gắn mọi tuyến của API v1 (mount dưới /api/v1 trong app.js). Service không truyền vào thì tự tạo bản mặc định;
// test truyền service giả theo đúng thứ tự tham số.
// Lưu ý: nhiều router dùng chung tiền tố (/services, /customer/requests, /technician/jobs, /office/requests) nên thứ tự mount quan trọng.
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
  notificationsService = createNotificationsService(),
  loyaltyService = createLoyaltyService(),
  billingService = createBillingService(),
  officeReviewsService = createOfficeReviewsService(),
  dispatchService = createDispatchService(),
  officeRequestsService = createOfficeRequestsService(),
  reportsService = createReportsService(),
  activityLogService = createActivityLogService(),
  dashboardService = createDashboardService({ reports: reportsService, activity: activityLogService }),
  officeRecordsService = createOfficeRecordsService(),
  cashHandoversService = createCashHandoversService(),
  technicianShiftsService = createTechnicianShiftsService(),
  followUpVisitsService = createFollowUpVisitsService(),
  attendanceService = createAttendanceService(),
  workShiftsService = createWorkShiftsService(),
  periodsViolationsService = createPeriodsViolationsService(),
  systemSettingsService = createSystemSettingsService(),
  salaryConfigService = createSalaryConfigService(),
  receivablesService = createReceivablesService(),
  holidaysService = createHolidaysService(),
  leavesService = createLeavesService(),
  materialWarrantiesService = createMaterialWarrantiesService(),
  officeWarrantiesService = createOfficeWarrantiesService(),
  materialsService = createMaterialsService(),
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
  router.get("/customer/services/:id/procedure", serviceCatalogController.publicProcedure);
  // Thợ phù hợp với dịch vụ theo chuyên môn (specialty.read: mặc định ADMIN, MANAGER).
  router.use("/services", createServiceTechnicianRoutes(technicianSpecialtyService, sessionService));

  // #2 Phân hệ Khách hàng tạo & quản lý đơn sửa chữa (Customer Requests - Mobile App)
  // Hóa đơn & thanh toán của đơn: /customer/requests/:id/bill, /payment-method, /payments/vietqr, /payments/confirm.
  router.use("/customer/requests", createCustomerBillingRoutes(billingService, sessionService));
  router.use(
    "/customer/requests",
    createCustomerRequestsRoutes(customerRequestsService, sessionService, technicianJobsService),
  );
  router.use(
    "/customer-requests",
    createCustomerRequestsRoutes(customerRequestsService, sessionService, technicianJobsService),
  );
  router.use(
    "/customer/addresses",
    createCustomerAddressRoutes(customerRequestsService, sessionService),
  );

  // #3 Phân hệ Thợ nhận việc & thao tác hiện trường (Technician Jobs - Mobile App)
  // Hóa đơn của việc (số tiền mặt cần thu): /technician/jobs/:id/bill.
  router.use("/technician/jobs", createTechnicianBillingRoutes(billingService, sessionService));
  router.use(
    "/technician/jobs",
    createTechnicianJobsRoutes(technicianJobsService, sessionService),
  );
  router.use(
    "/technician/profile",
    createTechnicianProfileRoutes(technicianJobsService, sessionService),
  );

  // #3b Văn phòng: nghiệm thu biên bản thợ nộp (WF2), thẩm định yêu cầu bảo hành (WF4).
  router.use("/office/requests", createOfficeReviewsRoutes(officeReviewsService, sessionService));
  // Văn phòng xác nhận thanh toán tay: POST /office/requests/:id/payments/confirm.
  router.use("/office/requests", createOfficePaymentRoutes(billingService, sessionService));
  // Văn phòng xem thợ phù hợp, gán / đổi thợ: GET /office/requests/:id/candidates, POST /office/requests/:id/assign.
  router.use("/office/requests", createDispatchRoutes(dispatchService, sessionService));
  // Bật / tắt tự động bắn đơn (bảng system_setting): văn phòng xem, người điều phối (request.manage) đổi.
  router.use("/office/dispatch/settings", createDispatchSettingsRoutes(systemSettingsService, sessionService));
  // Biên bản nghiệm thu, hóa đơn chứng từ: /office/requests/:id/acceptance-records, /office/requests/:id/invoices.
  router.use("/office/requests", createOfficeRecordsRoutes(officeRecordsService, sessionService));
  // Bảo hành linh kiện: POST /office/requests/:id/material-warranties/:warrantyId/replace | /void.
  router.use("/office/requests", createMaterialWarrantiesRoutes(materialWarrantiesService, sessionService));
  // Sổ thẻ bảo hành điện tử 2 giai đoạn: GET /office/warranties?phase=&search=&page=&limit=.
  router.use("/office/warranties", createOfficeWarrantiesRoutes(officeWarrantiesService, sessionService));
  // Lượt tái khám: POST / PATCH /office/requests/:id/follow-up-visit.
  router.use("/office/requests", createFollowUpVisitRoutes(followUpVisitsService, sessionService));
  // Văn phòng tìm / xem mọi đơn, đặt hộ hotline, hủy đơn, tạo đơn khắc phục: GET /all, GET /:id, POST /, POST /:id/cancel, POST /:id/rework.
  router.use("/office/requests", createOfficeRequestsRoutes(officeRequestsService, sessionService));
  // Bàn giao tiền mặt thợ thu: thợ nộp (/technician/handovers), văn phòng xác nhận / từ chối (/office/handovers).
  router.use("/technician/handovers", createTechnicianHandoverRoutes(cashHandoversService, sessionService));
  router.use("/office/handovers", createOfficeHandoverRoutes(cashHandoversService, sessionService));
  // Công nợ phải thu: danh sách đơn còn nợ, hạn trả, nhật ký nhắc nợ.
  router.use("/office/receivables", createReceivablesRoutes(receivablesService, sessionService));
  // Ca làm việc + lịch theo ngày: văn phòng (/office/shifts), thợ (/technician/schedule).
  router.use("/office/shifts", createOfficeShiftRoutes(technicianShiftsService, sessionService));
  router.use("/technician/schedule", createTechnicianScheduleRoutes(technicianShiftsService, sessionService));
  // Chấm công (mô hình VietHaShop + GPS khi vào ca): danh mục ca, kỳ công (đặt TRƯỚC /attendance), vào ca / lưới / duyệt, vi phạm.
  router.use("/shifts", createShiftRoutes(workShiftsService, sessionService));
  router.use("/attendance/periods", createAttendancePeriodRoutes(periodsViolationsService, sessionService));
  // Ngày lễ, xin nghỉ theo ca + lịch ca NVVP (đặt TRƯỚC /attendance).
  router.use("/attendance/holidays", createHolidayRoutes(holidaysService, sessionService));
  router.use("/attendance/leaves", createLeaveRoutes(leavesService, sessionService));
  router.use("/attendance", createAttendanceRoutes(attendanceService, sessionService, leavesService));
  router.use("/violations", createViolationRoutes(periodsViolationsService, sessionService));
  // Cấu hình lương: chính sách chức vụ + ghi đè riêng (đơn giá ca, phụ cấp, thưởng chuyên cần). Không tính lương.
  router.use("/salaries/config", createSalaryConfigRoutes(salaryConfigService, sessionService));
  // Webhook payOS báo tiền chuyển khoản về - xác thực bằng chữ ký HMAC (checksum key), không dùng phiên đăng nhập.
  router.use("/payments", createPaymentWebhookRoutes(billingService));

  // Khu vực phục vụ: 126 phường/xã Hà Nội sau sáp nhập (công khai, chỉ đọc).
  router.use("/locations", createLocationsRoutes());
  // Bảng giá vật tư niêm yết và chính sách hệ thống cho app (công khai, chỉ đọc).
  router.use("/customer/materials", createPublicMaterialsRoutes(materialsService));
  // Văn phòng / quản lý: danh sách vật tư + đặt số ngày bảo hành linh kiện (PATCH /office/materials/:id/warranty).
  router.use("/office/materials", createOfficeMaterialsRoutes(materialsService, sessionService));
  // Ngày lễ công khai (app / web tô xám ngày không đặt lịch được) — đặt TRƯỚC /config.
  router.use("/config/holidays", createPublicHolidayRoutes(holidaysService));
  router.use("/config", createAppConfigRoutes());
  // Điểm + nhận xét của khách theo dịch vụ (công khai, tên khách đã che).
  router.use("/customer/services", createServiceReviewsRoutes());

  // #4 Ảnh đính kèm (Khách & Thợ - Mobile App), lưu trên VPS và xem qua URL có chữ ký
  router.use("/uploads", createUploadsRoutes(uploadsService, sessionService));

  // #5 Thông báo trong app & chat khách ↔ thợ theo đơn (Mobile App)
  router.use("/notifications", createNotificationsRoutes(notificationsService, sessionService));

  // Báo cáo vận hành cho Manager (report.read): tổng quan, tải việc của thợ, việc cần chú ý.
  router.use("/reports", createReportsRoutes(reportsService, sessionService));
  // Trang chủ web: khối theo quyền người xem. Nhật ký thao tác cho ADMIN (account.read).
  router.use("/dashboard", createDashboardRoutes(dashboardService, sessionService));
  router.use("/admin/activity-logs", createActivityLogRoutes(activityLogService, sessionService));

  // #6 Điểm thưởng, hạng thành viên, ví voucher & đổi điểm (Khách - Mobile App)
  router.use("/customer/loyalty", createLoyaltyRoutes(loyaltyService, sessionService));
  router.use("/customer/vouchers", createVoucherRoutes(loyaltyService, sessionService));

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
  // Mọi thao tác đều cần đăng nhập; xem (GET) cần quyền đọc hoặc quản lý, ghi cần quyền quản lý.
  const staffOnly = (readCode, manageCode) => {
    const canRead = requireAnyPermission(readCode, manageCode);
    const canManage = requirePermission(manageCode);
    return [authenticate(sessionService), (req, res, next) => (req.method === "GET" ? canRead : canManage)(req, res, next)];
  };
  router.use(
    ["/management/services", "/admin/services"],
    ...staffOnly(PERMISSIONS.SERVICE_READ, PERMISSIONS.SERVICE_MANAGE),
    serviceCatalogRoutes,
  );
  router.use(
    ["/management/service-categories", "/admin/service-categories"],
    ...staffOnly(PERMISSIONS.CATEGORY_READ, PERMISSIONS.CATEGORY_MANAGE),
    serviceCategoryRoutes,
  );
  router.use(
    "/admin/technicians",
    createTechnicianSpecialtyRoutes(technicianSpecialtyService, sessionService),
  );
  return router;
}
