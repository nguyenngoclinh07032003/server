import { createServer } from 'node:http';
import { AppLogger } from './shared/logger/app-logger.js';

/**
 * Khởi động API tại cổng được cấu hình trong môi trường.
 *
 * Các module còn lại được import ĐỘNG bên trong bootstrap(): env.js ném lỗi ngay lúc
 * import nếu .env sai, và import tĩnh sẽ làm tiến trình chết với stack trace thô trước khi
 * .catch() bên dưới kịp ghi một dòng FATAL dễ đọc.
 */
async function bootstrap() {
  const [{ logger }, { createApp }, { env }, { sequelize }, { redis }, { checkConnections }, { createRealtimeGateway }, { startScheduler },
    { createActivityLogService }] = await Promise.all([
    import('./shared/utils/logger.js'),
    import('./app.js'),
    import('./config/env.js'),
    import('./config/sequelize.js'),
    import('./config/redis.js'),
    import('./config/connections.js'),
    import('./modules/realtime/realtime.gateway.js'),
    import('./modules/scheduler/scheduler.service.js'),
    import('./modules/activity-logs/activity-log.service.js'),
  ]);
  const log = logger.child('Bootstrap');
  // Đóng PostgreSQL (Sequelize) và Redis; dùng allSettled nên một bên lỗi không chặn bên kia.
  const closeConnections = () =>
    Promise.allSettled([sequelize.close(), redis.isOpen ? redis.quit() : Promise.resolve()]);

  await checkConnections();

  // Express và Socket.IO (realtime, /api/socket.io) dùng chung một HTTP server.
  const server = createServer(createApp());
  const realtime = createRealtimeGateway(server);
  // Tác vụ định kỳ của luồng đơn (tắt bằng SCHEDULER_ENABLED=false).
  const scheduler = env.SCHEDULER_ENABLED === 'true' ? startScheduler() : null;
  // Nhật ký thao tác cho ADMIN: nhận log.operation / log.auth, ghi lô vào Redis mỗi 2 giây.
  const activityLog = createActivityLogService();
  activityLog.start();
  server.listen(env.PORT, () =>
    log.info(`API listening on http://localhost:${env.PORT}`, {
      env: env.NODE_ENV, port: env.PORT, corsOrigin: env.CORS_ORIGIN, logLevel: env.LOG_LEVEL }));
  server.on('error', async (error) => {
    log.fatal(`Failed to listen on port ${env.PORT}`, error);
    await closeConnections();
    process.exitCode = 1;
  });

  let stopping = false;
  // Ngừng nhận yêu cầu mới rồi đóng kết nối PostgreSQL/Redis; tối đa chờ 10 giây.
  async function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    log.info(`Received ${signal}, shutting down`);
    const timer = setTimeout(() => {
      log.error('Shutdown exceeded 10s, forcing exit');
      process.exit(1);
    }, 10000);
    timer.unref();
    scheduler?.stop();
    realtime.close();
    server.close(async () => {
      await activityLog.stop(); // ghi nốt nhật ký còn trong bộ đệm trước khi đóng Redis
      await closeConnections();
      clearTimeout(timer);
      log.info('Server stopped');
    });
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Không có .catch(), lỗi khởi động thành UnhandledPromiseRejection với stack trace thô.
// Khởi động thất bại -> ghi một dòng FATAL dễ đọc rồi thoát với mã lỗi 1.
bootstrap().catch((error) => {
  AppLogger.bootstrap().child('Bootstrap').fatal('Bootstrap failed', error);
  process.exit(1);
});
