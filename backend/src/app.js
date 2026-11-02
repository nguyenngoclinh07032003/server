import express from "express";
import cors from "cors";
import { env } from "./config/env.js";
import { requestContext } from "./middlewares/request-context.js";
import { errorHandler, notFound } from "./middlewares/error-handler.js";
import { createRoutes } from "./routes/index.js";

// Tạo ứng dụng Express, gắn middleware và các tuyến API /api/v1.
export function createApp({
  authService,
  sessionService,
  adminAccountService,
  customerService,
  serviceRequestService,
  technicianService,
  serviceCategoryService,
  technicianSpecialtyService,
} = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable("x-powered-by");
  app.use(requestContext);

  const allowedOrigins = env.CORS_ORIGIN;
  app.use(
    cors({
      origin: (origin, callback) => {
        // Cho phép request không có origin (server-to-server, mobile app, Postman)
        // hoặc origin nằm trong danh sách CORS_ORIGIN
        // hoặc bất kỳ cổng nào từ localhost / 127.0.0.1
        // hoặc các domain thuộc hrmss.cyou
        if (
          !origin ||
          allowedOrigins.includes(origin) ||
          /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ||
          /^https?:\/\/([a-z0-9-]+\.)*hrmss\.cyou(:\d+)?$/.test(origin)
        ) {
          return callback(null, true);
        }
        return callback(new Error(`CORS blocked for origin: ${origin}`));
      },
      credentials: true,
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
      customerService,
      serviceRequestService,
      technicianService,
      serviceCategoryService,
      technicianSpecialtyService,
    ),
  );
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
