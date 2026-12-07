import express from "express";
import cors from "cors";
import path from "node:path";
import { isAllowedOrigin } from "./modules/auth/refresh-cookie.js";
import { requestContext } from "./shared/middlewares/request-context.js";
import { errorHandler, notFound } from "./shared/middlewares/error-handler.js";
import { createRoutes } from "./routes.js";
import { AppError } from "./shared/utils/app-error.js";
import { env } from "./config/env.js";
import { MEDIA_PATH } from "./shared/utils/media-url.js";
import { ATTACHMENT_MEDIA_PATH, verifyAttachmentMedia } from "./shared/utils/attachment-media.js";

// Tạo ứng dụng Express, gắn middleware và các tuyến API /api/v1.
// Service không truyền (undefined) thì createRoutes tự tạo bản mặc định; test inject service giả qua đây.
export function createApp({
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
  mediaDir = env.UPLOAD_DIR,
} = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable("x-powered-by");

  // Defense-in-Depth Security Headers: Chống MIME-Sniffing, Clickjacking và XSS
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  app.use(requestContext);

  app.use(
    cors({
      origin: (origin, callback) => {
        // Cho phép request không có origin (server-to-server, mobile app, Postman)
        // hoặc origin nằm trong danh sách CORS_ORIGIN
        if (!origin || isAllowedOrigin(origin)) {
          return callback(null, true);
        }
        // Trả 403 theo hợp đồng lỗi chung thay vì để Error thường thành 500.
        return callback(new AppError(403, 'ORIGIN_FORBIDDEN', 'Invalid request origin.'));
      },
      credentials: true,
      // Cho FE đọc X-Request-Id để hiển thị/gửi kèm khi báo lỗi, tra đúng dòng log phía server.
      exposedHeaders: ["X-Request-Id"],
    }),
  );

  // Ảnh dịch vụ đã nén lưu trên VPS (UPLOAD_DIR). Tên file là UUID ngẫu nhiên và không đổi nội dung -> cache lâu.
  for (const folder of ["avatars", "services"]) {
    app.use(`${MEDIA_PATH}/${folder}`, express.static(path.join(mediaDir, folder), {
      index: false, dotfiles: "deny", immutable: true, maxAge: "30d",
    }));
  }

  app.get(`${ATTACHMENT_MEDIA_PATH}/*`, (req, res, next) => {
    const key = req.params[0];
    const missing = () => new AppError(404, "ATTACHMENT_NOT_FOUND", "Image not found.");
    if (!verifyAttachmentMedia(key, req.query.expires, req.query.sig)) return next(missing());
    return res.sendFile(key, {
      root: mediaDir, dotfiles: "deny", cacheControl: false, lastModified: false,
    }, (error) => {
      if (error) next(error.status === 404 ? missing() : error);
    });
  });

  // Webhook payOS ký trên object "data" đã parse (không cần body gốc) -> chỉ cần express.json thường.
  app.use(express.json({ limit: "32kb", strict: true }));
  app.get("/", (_req, res) => {
    res.status(200).json({ message: "Connected to the server." });
  });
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
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
