import express from "express";
import cors from "cors";
import { isAllowedOrigin } from "./modules/auth/refresh-cookie.js";
import { requestContext } from "./shared/middlewares/request-context.js";
import { errorHandler, notFound } from "./shared/middlewares/error-handler.js";
import { createRoutes } from "./routes.js";
import { AppError } from "./shared/utils/app-error.js";

// Tạo ứng dụng Express, gắn middleware và các tuyến API /api/v1.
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
        return callback(new AppError(403, 'ORIGIN_FORBIDDEN', 'Nguồn yêu cầu không hợp lệ.'));
      },
      credentials: true,
      // Cho FE đọc X-Request-Id để hiển thị/gửi kèm khi báo lỗi, tra đúng dòng log phía server.
      exposedHeaders: ["X-Request-Id"],
    }),
  );

  app.use(express.json({ limit: "32kb", strict: true }));
  app.get("/", (_req, res) => {
    res.status(200).json({ message: "Đã kết nối đến server" });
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
    ),
  );
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
