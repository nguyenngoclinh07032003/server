// express: framework web, nhận request HTTP và trả response.
import express from "express";
// cors: middleware quyết định trang web nào (origin) được phép gọi API từ trình duyệt.
import cors from "cors";
// isAllowedOrigin: kiểm tra origin có nằm trong danh sách CORS_ORIGIN của .env không.
import { isAllowedOrigin } from "./modules/auth/refresh-cookie.js";
// requestContext: gắn mã X-Request-Id cho mỗi request và ghi một dòng log truy cập khi xong.
import { requestContext } from "./shared/middlewares/request-context.js";
// notFound: trả 404 khi không có API khớp; errorHandler: đổi mọi lỗi thành JSON chuẩn trả cho app.
import { errorHandler, notFound } from "./shared/middlewares/error-handler.js";
// createRoutes: gom toàn bộ API của các module (routes.js).
import { createRoutes } from "./routes.js";
// AppError: lỗi có mã HTTP + mã lỗi rõ ràng.
import { AppError } from "./shared/utils/app-error.js";
// env: biến môi trường đã kiểm tra (UPLOAD_DIR, CORS_ORIGIN...).
import { env } from "./config/env.js";
// MEDIA_PATH = '/api/v1/media': đường dẫn công khai để app tải ảnh dịch vụ.
import { MEDIA_PATH } from "./shared/utils/media-url.js";

// Tạo ứng dụng Express, gắn middleware và các tuyến API /api/v1.
// Tham số là các service; không truyền (server.js gọi createApp()) thì routes.js tự tạo service thật.
// Test truyền service giả để chạy API mà không cần DB thật.
export function createApp({
  // Đăng nhập / phiên đăng nhập / quản trị tài khoản.
  authService,
  sessionService,
  adminAccountService,
  // Danh mục dịch vụ, nhóm dịch vụ, chuyên môn thợ.
  serviceCatalogService,
  serviceCategoryService,
  technicianSpecialtyService,
  // Nghiệp vụ app: đơn của khách, việc của thợ, ảnh, thông báo, điểm thưởng, hóa đơn / thanh toán.
  customerRequestsService,
  technicianJobsService,
  uploadsService,
  notificationsService,
  loyaltyService,
  billingService,
  // Nghiệp vụ web văn phòng: nghiệm thu, điều phối, quản lý đơn, báo cáo, nhật ký, trang chủ, chứng từ, tiền mặt, ca làm, tái khám.
  officeReviewsService,
  dispatchService,
  officeRequestsService,
  reportsService,
  activityLogService,
  dashboardService,
  officeRecordsService,
  cashHandoversService,
  technicianShiftsService,
  followUpVisitsService,
  // mediaDir: thư mục chứa ảnh đã nén trên VPS (mặc định UPLOAD_DIR trong .env).
  mediaDir = env.UPLOAD_DIR,
} = {}) {
  // app: ứng dụng Express mới.
  const app = express();
  // Tin 1 lớp proxy (Caddy) đứng trước: lấy đúng IP thật của người dùng từ header X-Forwarded-For (cần cho giới hạn tần suất).
  app.set('trust proxy', 1);
  // Ẩn header "X-Powered-By: Express" để kẻ tấn công không biết server dùng công nghệ gì.
  app.disable("x-powered-by");

  // Defense-in-Depth Security Headers: Chống MIME-Sniffing, Clickjacking và XSS
  app.use((_req, res, next) => {
    // nosniff: trình duyệt không được tự đoán kiểu file (chặn biến file thường thành script).
    res.setHeader("X-Content-Type-Options", "nosniff");
    // DENY: không cho trang khác nhúng API/trang này vào iframe (chống clickjacking).
    res.setHeader("X-Frame-Options", "DENY");
    // Chỉ gửi tên miền (không gửi đường dẫn đầy đủ) khi chuyển sang trang khác.
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    // Đi tiếp tới middleware sau.
    next();
  });

  // Gắn mã request + log truy cập cho mọi request (để tra lỗi theo X-Request-Id).
  app.use(requestContext);

  // Cấu hình CORS: chỉ web của nhóm (trong CORS_ORIGIN) gọi được API từ trình duyệt.
  app.use(
    cors({
      // origin: hàm tự quyết cho phép hay chặn từng origin.
      origin: (origin, callback) => {
        // Cho phép request không có origin (server-to-server, mobile app, Postman)
        // hoặc origin nằm trong danh sách CORS_ORIGIN
        if (!origin || isAllowedOrigin(origin)) {
          return callback(null, true);
        }
        // Trả 403 theo hợp đồng lỗi chung thay vì để Error thường thành 500.
        return callback(new AppError(403, 'ORIGIN_FORBIDDEN', 'Invalid request origin.'));
      },
      // credentials: cho phép gửi kèm cookie (cookie refresh token của web).
      credentials: true,
      // Cho FE đọc X-Request-Id để hiển thị/gửi kèm khi báo lỗi, tra đúng dòng log phía server.
      exposedHeaders: ["X-Request-Id"],
    }),
  );

  // Ảnh dịch vụ đã nén lưu trên VPS (UPLOAD_DIR). Tên file là UUID ngẫu nhiên và không đổi nội dung -> cache lâu.
  // index: false = không liệt kê thư mục; dotfiles: "deny" = chặn file ẩn (.env...); maxAge 30 ngày cho app đỡ tải lại.
  app.use(MEDIA_PATH, express.static(mediaDir, { index: false, dotfiles: "deny", immutable: true, maxAge: "30d" }));

  // Webhook payOS ký trên object "data" đã parse (không cần body gốc) -> chỉ cần express.json thường.
  // Đọc body JSON; tối đa 32kb để chống gửi body khổng lồ làm tràn bộ nhớ; strict: chỉ nhận object/mảng.
  app.use(express.json({ limit: "32kb", strict: true }));
  // GET / : kiểm tra nhanh server còn sống (app / Caddy gọi thử).
  app.get("/", (_req, res) => {
    res.status(200).json({ message: "Connected to the server." });
  });
  // Gắn toàn bộ API dưới tiền tố /api/v1, truyền các service vào routes.js (undefined -> routes.js tự tạo).
  app.use(
    "/api/v1",
    createRoutes(
      authService,
      sessionService,
      adminAccountService,
      serviceCatalogService,
      serviceCategoryService,
      technicianSpecialtyService,
      customerRequestsService,
      technicianJobsService,
      uploadsService,
      notificationsService,
      loyaltyService,
      billingService,
      officeReviewsService,
      dispatchService,
      officeRequestsService,
      reportsService,
      activityLogService,
      dashboardService,
      officeRecordsService,
      cashHandoversService,
      technicianShiftsService,
      followUpVisitsService,
    ),
  );
  // Không API nào khớp -> lỗi 404 NOT_FOUND.
  app.use(notFound);
  // Middleware cuối: bắt mọi lỗi và trả JSON { success: false, code, message } cho app.
  app.use(errorHandler);
  // Trả app để server.js bọc vào máy chủ HTTP (test thì gọi thẳng bằng supertest).
  return app;
}
