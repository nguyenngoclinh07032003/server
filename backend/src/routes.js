// Quản trị tài khoản (web ADMIN): đường dẫn API + service xử lý.
import { createAdminAccountRoutes } from "./modules/admin-accounts/admin-account.routes.js";
import { createAdminAccountService } from "./modules/admin-accounts/admin-account.service.js";
// Phiên đăng nhập: kiểm tra access token, quyền của người gọi (dùng cho mọi API cần đăng nhập).
import { createSessionService } from "./modules/auth/session.service.js";
// Đăng ký / đăng nhập / đổi mật khẩu / xác minh email (app và web): đường dẫn + service.
import { createAuthRoutes } from "./modules/auth/auth.routes.js";
import { createAuthService } from "./modules/auth/auth.service.js";
// Danh mục dịch vụ sửa chữa: đường dẫn, service và controller (controller dùng riêng cho các API công khai của app khách).
import { createServiceCatalogRoutes } from "./modules/service-catalog/service-catalog.routes.js";
import { createServiceCatalogService } from "./modules/service-catalog/service-catalog.service.js";
import { createServiceCatalogController } from "./modules/service-catalog/service-catalog.controller.js";
// Vai trò và danh mục quyền (màn phân quyền RBAC trên web).
import { createRoleRoutes, createPermissionRoutes } from "./modules/roles/role.routes.js";
// /settings: danh sách vai trò cho màn cài đặt trên web.
import { createSettingsRoutes } from "./modules/admin-accounts/settings.routes.js";
// Quản lý nhân sự và chức vụ (web).
import { createUsersRoutes } from "./modules/users/users.routes.js";
// Nhóm dịch vụ (danh mục cha của dịch vụ): đường dẫn + service.
import { createServiceCategoryRoutes } from "./modules/service-categories/service-category.routes.js";
import { createServiceCategoryService } from "./modules/service-categories/service-category.service.js";
// Chuyên môn thợ: gán chuyên môn cho thợ, và tìm thợ phù hợp một dịch vụ.
import { createTechnicianSpecialtyRoutes, createServiceTechnicianRoutes } from "./modules/technician-specialties/technician-specialty.routes.js";
import { createTechnicianSpecialtyService } from "./modules/technician-specialties/technician-specialty.service.js";
// Đơn sửa chữa của khách + sổ địa chỉ (app khách).
import { createCustomerRequestsRoutes, createCustomerAddressRoutes } from "./modules/customer-requests/customer-requests.routes.js";
import { createCustomerRequestsService } from "./modules/customer-requests/customer-requests.service.js";
// Việc của thợ + hồ sơ thợ (app thợ).
import { createTechnicianJobsRoutes, createTechnicianProfileRoutes } from "./modules/technician-jobs/technician-jobs.routes.js";
import { createTechnicianJobsService } from "./modules/technician-jobs/technician-jobs.service.js";
// Tải ảnh đính kèm (ảnh lỗi thiết bị, ảnh hiện trường) từ hai app.
import { createUploadsRoutes } from "./modules/uploads/uploads.routes.js";
import { createUploadsService } from "./modules/uploads/uploads.service.js";
// Thông báo trong app (chuông thông báo).
import { createNotificationsRoutes } from "./modules/notifications/notifications.routes.js";
import { createNotificationsService } from "./modules/notifications/notifications.service.js";
// Điểm thưởng, hạng thành viên và ví voucher (app khách).
import { createLoyaltyRoutes, createVoucherRoutes } from "./modules/loyalty/loyalty.routes.js";
import { createLoyaltyService } from "./modules/loyalty/loyalty.service.js";
// Menu động của web (lọc theo quyền).
import { createMenuRoutes } from "./modules/menus/menu.routes.js";
// Hóa đơn và thanh toán: phần của khách, của thợ và của văn phòng.
import { createCustomerBillingRoutes, createTechnicianBillingRoutes, createOfficePaymentRoutes } from "./modules/billing/billing.routes.js";
// Webhook payOS (payOS gọi vào khi khách chuyển khoản xong).
import { createPaymentWebhookRoutes } from "./modules/billing/payments.routes.js";
// Service hóa đơn / thanh toán dùng chung cho các route trên.
import { createBillingService } from "./modules/billing/billing.service.js";
// Văn phòng nghiệm thu biên bản và thẩm định bảo hành (web).
import { createOfficeReviewsRoutes } from "./modules/office-reviews/office-reviews.routes.js";
import { createOfficeReviewsService } from "./modules/office-reviews/office-reviews.service.js";
// Danh sách phường/xã Hà Nội (chọn khu vực khi nhập địa chỉ).
import { createLocationsRoutes } from "./modules/locations/locations.routes.js";
// Bảng giá vật tư công khai (app khách xem).
import { createPublicMaterialsRoutes } from "./modules/materials/materials.routes.js";
// Cấu hình công khai cho app (bảng hạng thành viên, chính sách...).
import { createAppConfigRoutes } from "./modules/app-config/app-config.routes.js";
// Đánh giá công khai theo dịch vụ (app khách xem trước khi đặt).
import { createServiceReviewsRoutes } from "./modules/service-reviews/service-reviews.routes.js";
// Điều phối: xem thợ phù hợp, gán / đổi thợ (web văn phòng).
import { createDispatchRoutes } from "./modules/dispatch/dispatch.routes.js";
import { createDispatchService } from "./modules/dispatch/dispatch.service.js";
// Văn phòng quản lý mọi đơn (tìm, xem, đặt hộ, hủy, tạo đơn khắc phục).
import { createOfficeRequestsRoutes } from "./modules/office-requests/office-requests.routes.js";
import { createOfficeRequestsService } from "./modules/office-requests/office-requests.service.js";
// Báo cáo vận hành cho MANAGER.
import { createReportsRoutes } from "./modules/reports/reports.routes.js";
import { createReportsService } from "./modules/reports/reports.service.js";
// Nhật ký thao tác cho ADMIN.
import { createActivityLogRoutes } from "./modules/activity-logs/activity-log.routes.js";
import { createActivityLogService } from "./modules/activity-logs/activity-log.service.js";
// Trang chủ web (các khối số liệu theo quyền).
import { createDashboardRoutes } from "./modules/dashboard/dashboard.routes.js";
import { createDashboardService } from "./modules/dashboard/dashboard.service.js";
// Chứng từ của đơn: biên bản nghiệm thu, hóa đơn.
import { createOfficeRecordsRoutes } from "./modules/office-records/office-records.routes.js";
import { createOfficeRecordsService } from "./modules/office-records/office-records.service.js";
// Bàn giao tiền mặt: thợ nộp, văn phòng xác nhận.
import { createTechnicianHandoverRoutes, createOfficeHandoverRoutes } from "./modules/cash-handovers/cash-handovers.routes.js";
import { createCashHandoversService } from "./modules/cash-handovers/cash-handovers.service.js";
// Ca làm của thợ: văn phòng xếp ca, thợ xem lịch.
import { createOfficeShiftRoutes, createTechnicianScheduleRoutes } from "./modules/technician-shifts/technician-shifts.routes.js";
import { createTechnicianShiftsService } from "./modules/technician-shifts/technician-shifts.service.js";
// Chấm công: kỳ công, chấm công, danh mục ca, vi phạm.
import {
  createAttendancePeriodRoutes, createAttendanceRoutes, createShiftRoutes, createViolationRoutes,
} from "./modules/attendance/attendance.routes.js";
// Service danh mục ca làm việc.
import { createWorkShiftsService } from "./modules/attendance/work-shifts.service.js";
// Service kỳ công và vi phạm.
import { createPeriodsViolationsService } from "./modules/attendance/periods-violations.service.js";
// Cài đặt điều phối (bật / tắt tự động bắn đơn cho thợ): đường dẫn + service.
import { createDispatchSettingsRoutes } from "./modules/system-settings/system-settings.routes.js";
import { createSystemSettingsService } from "./modules/system-settings/system-settings.service.js";
// Service chấm công (vào ca, lưới công, duyệt).
import { createAttendanceService } from "./modules/attendance/attendance.service.js";
// Cấu hình lương: đường dẫn + service.
import { createSalaryConfigRoutes } from "./modules/salaries/salary-config.routes.js";
import { createSalaryConfigService } from "./modules/salaries/salary-config.service.js";
// Lượt tái khám của đơn: đường dẫn + service.
import { createFollowUpVisitRoutes } from "./modules/follow-up-visits/follow-up-visits.routes.js";
import { createFollowUpVisitsService } from "./modules/follow-up-visits/follow-up-visits.service.js";
// Công nợ phải thu: đường dẫn + service.
import { createReceivablesRoutes } from "./modules/receivables/receivables.routes.js";
import { createReceivablesService } from "./modules/receivables/receivables.service.js";
// authenticate: middleware bắt buộc đăng nhập (dùng cho các đường dẫn cũ ở cuối file).
import { authenticate } from "./shared/middlewares/authenticate.js";
// requireAnyPermission: có 1 trong các quyền là qua; requirePermission: phải có đúng quyền đó.
import { requireAnyPermission, requirePermission } from "./shared/middlewares/authorize.js";
// Danh sách mã quyền dùng chung.
import { PERMISSIONS } from "./shared/constants/permissions.js";
// Router của Express để gom mọi đường dẫn API.
import { Router } from "express";

// Gắn các tuyến xác thực và quản trị vào router API v1.
// Mỗi tham số là một service; app.js không truyền thì dùng giá trị mặc định = tạo service thật (test truyền service giả).
export function createRoutes(
  // Đăng nhập, phiên, quản trị tài khoản.
  authService = createAuthService(),
  sessionService = createSessionService(),
  adminAccountService = createAdminAccountService(),
  // Danh mục dịch vụ, nhóm dịch vụ, chuyên môn thợ.
  serviceCatalogService = createServiceCatalogService(),
  serviceCategoryService = createServiceCategoryService(),
  technicianSpecialtyService = createTechnicianSpecialtyService(),
  // Nghiệp vụ hai app: đơn khách, việc thợ, ảnh, thông báo, điểm thưởng, hóa đơn.
  customerRequestsService = createCustomerRequestsService(),
  technicianJobsService = createTechnicianJobsService(),
  uploadsService = createUploadsService(),
  notificationsService = createNotificationsService(),
  loyaltyService = createLoyaltyService(),
  billingService = createBillingService(),
  // Nghiệp vụ web văn phòng / quản lý.
  officeReviewsService = createOfficeReviewsService(),
  dispatchService = createDispatchService(),
  officeRequestsService = createOfficeRequestsService(),
  reportsService = createReportsService(),
  activityLogService = createActivityLogService(),
  // Trang chủ web dùng lại service báo cáo và nhật ký ở trên.
  dashboardService = createDashboardService({ reports: reportsService, activity: activityLogService }),
  officeRecordsService = createOfficeRecordsService(),
  cashHandoversService = createCashHandoversService(),
  technicianShiftsService = createTechnicianShiftsService(),
  followUpVisitsService = createFollowUpVisitsService(),
  // Chấm công, ca, kỳ công / vi phạm, cài đặt hệ thống, cấu hình lương, công nợ.
  attendanceService = createAttendanceService(),
  workShiftsService = createWorkShiftsService(),
  periodsViolationsService = createPeriodsViolationsService(),
  systemSettingsService = createSystemSettingsService(),
  salaryConfigService = createSalaryConfigService(),
  receivablesService = createReceivablesService(),
) {
  // router: router gốc, app.js gắn nó ở /api/v1.
  const router = Router();
  // Controller dịch vụ: dùng cho 3 API công khai /customer/services bên dưới.
  const serviceCatalogController = createServiceCatalogController(serviceCatalogService);
  // Tạo sẵn router dịch vụ và nhóm dịch vụ một lần, vì được gắn ở cả đường dẫn mới lẫn đường dẫn cũ.
  const serviceCatalogRoutes = createServiceCatalogRoutes(serviceCatalogService, sessionService);
  const serviceCategoryRoutes = createServiceCategoryRoutes(serviceCategoryService, sessionService);

  // GET /api/v1: kiểm tra nhanh API còn sống.
  router.get("/", (_req, res) =>
    res.status(200).json({ message: "Connected to the server." }),
  );

  // #1 Dịch vụ & danh mục: khách xem mục đang bật; nội bộ có quyền quản lý xem cả mục đã ẩn và tạo/sửa/bật tắt.
  // Web: màn quản lý dịch vụ và nhóm dịch vụ.
  router.use("/services", serviceCatalogRoutes);
  router.use("/service-categories", serviceCategoryRoutes);
  // App khách hàng: chỉ xem công khai.
  // Màn danh sách dịch vụ, chi tiết một dịch vụ, và quy trình sửa của dịch vụ đó.
  router.get("/customer/services", serviceCatalogController.publicList);
  router.get("/customer/services/:id", serviceCatalogController.publicDetail);
  router.get("/customer/services/:id/procedure", serviceCatalogController.publicProcedure);
  // Thợ phù hợp với dịch vụ theo chuyên môn (specialty.read: mặc định ADMIN, MANAGER).
  router.use("/services", createServiceTechnicianRoutes(technicianSpecialtyService, sessionService));

  // #2 Phân hệ Khách hàng tạo & quản lý đơn sửa chữa (Customer Requests - Mobile App)
  // Hóa đơn & thanh toán của đơn: /customer/requests/:id/bill, /payment-method, /payments/vietqr, /payments/confirm.
  router.use("/customer/requests", createCustomerBillingRoutes(billingService, sessionService));
  // App khách: đặt lịch, "Đơn của tôi", chi tiết đơn, theo dõi thợ, hủy, duyệt báo giá, đánh giá, bảo hành.
  router.use(
    "/customer/requests",
    createCustomerRequestsRoutes(customerRequestsService, sessionService),
  );
  // Đường dẫn cũ /customer-requests: trỏ tới đúng bộ API đơn khách như trên (hai đường dẫn, một chức năng).
  router.use(
    "/customer-requests",
    createCustomerRequestsRoutes(customerRequestsService, sessionService),
  );
  // App khách: sổ địa chỉ ở bước đặt lịch.
  router.use(
    "/customer/addresses",
    createCustomerAddressRoutes(customerRequestsService, sessionService),
  );

  // #3 Phân hệ Thợ nhận việc & thao tác hiện trường (Technician Jobs - Mobile App)
  // Hóa đơn của việc (số tiền mặt cần thu): /technician/jobs/:id/bill.
  router.use("/technician/jobs", createTechnicianBillingRoutes(billingService, sessionService));
  // App thợ: việc đang mở để nhận, danh sách việc, xuất phát, đến nơi, chẩn đoán, báo giá, vật tư, hoàn thành.
  router.use(
    "/technician/jobs",
    createTechnicianJobsRoutes(technicianJobsService, sessionService),
  );
  // App thợ: hồ sơ thợ và trạng thái sẵn sàng nhận việc.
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
  // Lượt tái khám: POST / PATCH /office/requests/:id/follow-up-visit.
  router.use("/office/requests", createFollowUpVisitRoutes(followUpVisitsService, sessionService));
  // Văn phòng tìm / xem mọi đơn, đặt hộ hotline, hủy đơn, tạo đơn khắc phục: GET /all, GET /:id, POST /, POST /:id/cancel, POST /:id/rework.
  router.use("/office/requests", createOfficeRequestsRoutes(officeRequestsService, sessionService));
  // Bàn giao tiền mặt thợ thu: thợ nộp (/technician/handovers), văn phòng xác nhận / từ chối (/office/handovers).
  // App thợ: màn nộp tiền mặt.
  router.use("/technician/handovers", createTechnicianHandoverRoutes(cashHandoversService, sessionService));
  // Web văn phòng: màn xác nhận tiền thợ nộp.
  router.use("/office/handovers", createOfficeHandoverRoutes(cashHandoversService, sessionService));
  // Công nợ phải thu: danh sách đơn còn nợ, hạn trả, nhật ký nhắc nợ.
  router.use("/office/receivables", createReceivablesRoutes(receivablesService, sessionService));
  // Ca làm việc + lịch theo ngày: văn phòng (/office/shifts), thợ (/technician/schedule).
  // Web văn phòng: xếp ca cho thợ.
  router.use("/office/shifts", createOfficeShiftRoutes(technicianShiftsService, sessionService));
  // App thợ: màn lịch làm việc.
  router.use("/technician/schedule", createTechnicianScheduleRoutes(technicianShiftsService, sessionService));
  // Chấm công (mô hình VietHaShop + GPS khi vào ca): danh mục ca, kỳ công (đặt TRƯỚC /attendance), vào ca / lưới / duyệt, vi phạm.
  // Danh mục ca làm việc.
  router.use("/shifts", createShiftRoutes(workShiftsService, sessionService));
  // Kỳ công (phải gắn trước /attendance để không bị router /attendance bắt nhầm).
  router.use("/attendance/periods", createAttendancePeriodRoutes(periodsViolationsService, sessionService));
  // Vào ca, lưới chấm công, duyệt ca.
  router.use("/attendance", createAttendanceRoutes(attendanceService, sessionService));
  // Vi phạm chấm công.
  router.use("/violations", createViolationRoutes(periodsViolationsService, sessionService));
  // Cấu hình lương: chính sách chức vụ + ghi đè riêng (đơn giá ca, phụ cấp, thưởng chuyên cần). Không tính lương.
  router.use("/salaries/config", createSalaryConfigRoutes(salaryConfigService, sessionService));
  // Webhook payOS báo tiền chuyển khoản về - xác thực bằng chữ ký HMAC (checksum key), không dùng phiên đăng nhập.
  router.use("/payments", createPaymentWebhookRoutes(billingService));

  // Khu vực phục vụ: 126 phường/xã Hà Nội sau sáp nhập (công khai, chỉ đọc).
  // GET /locations/hanoi/wards: danh sách phường/xã để chọn khi nhập địa chỉ.
  router.use("/locations", createLocationsRoutes());
  // Bảng giá vật tư niêm yết và chính sách hệ thống cho app (công khai, chỉ đọc).
  // App khách: bảng giá vật tư.
  router.use("/customer/materials", createPublicMaterialsRoutes());
  // App: cấu hình công khai (GET /config/public).
  router.use("/config", createAppConfigRoutes());
  // Điểm + nhận xét của khách theo dịch vụ (công khai, tên khách đã che).
  // App khách: phần đánh giá trên màn chi tiết dịch vụ (GET /customer/services/:id/reviews).
  router.use("/customer/services", createServiceReviewsRoutes());

  // #4 Ảnh đính kèm (Khách & Thợ - Mobile App), lưu Cloudinary chế độ riêng tư
  router.use("/uploads", createUploadsRoutes(uploadsService, sessionService));

  // #5 Thông báo trong app & chat khách ↔ thợ theo đơn (Mobile App)
  router.use("/notifications", createNotificationsRoutes(notificationsService, sessionService));

  // Báo cáo vận hành cho Manager (report.read): tổng quan, tải việc của thợ, việc cần chú ý.
  router.use("/reports", createReportsRoutes(reportsService, sessionService));
  // Trang chủ web: khối theo quyền người xem. Nhật ký thao tác cho ADMIN (account.read).
  router.use("/dashboard", createDashboardRoutes(dashboardService, sessionService));
  // Web ADMIN: màn nhật ký thao tác.
  router.use("/admin/activity-logs", createActivityLogRoutes(activityLogService, sessionService));

  // #6 Điểm thưởng, hạng thành viên, ví voucher & đổi điểm (Khách - Mobile App)
  // App khách: màn điểm & hạng thành viên.
  router.use("/customer/loyalty", createLoyaltyRoutes(loyaltyService, sessionService));
  // App khách: ví voucher, danh mục đổi điểm, đổi điểm lấy voucher.
  router.use("/customer/vouchers", createVoucherRoutes(loyaltyService, sessionService));

  // Tuyến Roles & Permissions (Cài đặt vai trò và quyền hạn RBAC)
  // undefined = để route tự tạo service mặc định của nó.
  router.use("/roles", createRoleRoutes(undefined, sessionService));
  router.use("/permissions", createPermissionRoutes(undefined, sessionService));

  // Menu động: GET /menu lọc theo quyền người đăng nhập; /menu/admin/* cần menu.manage.
  router.use("/menu", createMenuRoutes(undefined, sessionService));

  // Tuyến Quản lý Nhân sự & Vị trí chức vụ (Dành cho Front-end Portal)
  router.use("/users", createUsersRoutes(sessionService));

  // App + web: đăng ký, đăng nhập (web dùng cookie, app dùng /auth/mobile/*), hồ sơ, đổi / quên mật khẩu, đăng xuất.
  router.use("/auth", createAuthRoutes(authService, sessionService));
  // Web: danh sách vai trò cho màn cài đặt (GET /settings/roles).
  router.use("/settings", createSettingsRoutes(adminAccountService, sessionService));
  // Web: quản lý tài khoản (xem, tạo tài khoản khách hộ, đổi trạng thái, xóa).
  router.use(
    "/admin/accounts",
    createAdminAccountRoutes(adminAccountService, sessionService),
  );
  // Alias cũ (deprecated) của /services và /service-categories, sẽ xóa khi FE đã chuyển sang đường dẫn mới.
  // Mọi thao tác đều cần đăng nhập; xem (GET) cần quyền đọc hoặc quản lý, ghi cần quyền quản lý.
  // staffOnly: trả về mảng 2 middleware [bắt đăng nhập, kiểm tra quyền theo loại request].
  const staffOnly = (readCode, manageCode) => {
    // canRead: có quyền đọc HOẶC quyền quản lý là được xem.
    const canRead = requireAnyPermission(readCode, manageCode);
    // canManage: phải có quyền quản lý mới được tạo / sửa / xóa.
    const canManage = requirePermission(manageCode);
    // Request GET dùng canRead, các method khác dùng canManage.
    return [authenticate(sessionService), (req, res, next) => (req.method === "GET" ? canRead : canManage)(req, res, next)];
  };
  // Đường dẫn cũ của dịch vụ: /management/services và /admin/services (dấu ... = trải mảng middleware ra).
  router.use(
    ["/management/services", "/admin/services"],
    ...staffOnly(PERMISSIONS.SERVICE_READ, PERMISSIONS.SERVICE_MANAGE),
    serviceCatalogRoutes,
  );
  // Đường dẫn cũ của nhóm dịch vụ.
  router.use(
    ["/management/service-categories", "/admin/service-categories"],
    ...staffOnly(PERMISSIONS.CATEGORY_READ, PERMISSIONS.CATEGORY_MANAGE),
    serviceCategoryRoutes,
  );
  // Web: xem / gán chuyên môn cho từng thợ (/admin/technicians/:user_id/specialties).
  router.use(
    "/admin/technicians",
    createTechnicianSpecialtyRoutes(technicianSpecialtyService, sessionService),
  );
  // Trả router để app.js gắn vào /api/v1.
  return router;
}
