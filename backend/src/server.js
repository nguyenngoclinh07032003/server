// createServer: tạo máy chủ HTTP gốc của Node; Express và Socket.IO cùng chạy trên máy chủ này.
import { createServer } from 'node:http';
// AppLogger: logger dự phòng, dùng được ngay cả khi .env sai (để ghi dòng FATAL lúc khởi động hỏng).
import { AppLogger } from './shared/logger/app-logger.js';

/**
 * Khởi động API tại cổng được cấu hình trong môi trường.
 *
 * Các module còn lại được import ĐỘNG bên trong bootstrap(): env.js ném lỗi ngay lúc
 * import nếu .env sai, và import tĩnh sẽ làm tiến trình chết với stack trace thô trước khi
 * .catch() bên dưới kịp ghi một dòng FATAL dễ đọc.
 */
async function bootstrap() {
  // Nạp song song (Promise.all) các module cần thiết rồi lấy ra đúng hàm/biến cần dùng:
  // logger, createApp (Express), env (biến môi trường), sequelize (PostgreSQL), redis, checkConnections,
  // createRealtimeGateway (Socket.IO), startScheduler (tác vụ định kỳ), createActivityLogService (nhật ký cho ADMIN).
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
  // log: logger con gắn nhãn 'Bootstrap' cho các dòng log lúc khởi động / tắt.
  const log = logger.child('Bootstrap');
  // closeConnections: đóng PostgreSQL và Redis (Redis chỉ đóng nếu đang mở); allSettled = chờ cả hai dù một cái lỗi.
  const closeConnections = () =>
    Promise.allSettled([sequelize.close(), redis.isOpen ? redis.quit() : Promise.resolve()]);

  // Kiểm tra kết nối PostgreSQL + Redis trước; lỗi thì dừng luôn, không mở cổng nhận request.
  await checkConnections();

  // Express và Socket.IO (realtime, /api/socket.io) dùng chung một HTTP server.
  // server: máy chủ HTTP bọc ứng dụng Express (createApp() không truyền gì -> dùng service thật mặc định).
  const server = createServer(createApp());
  // realtime: cổng Socket.IO để app nhận sự kiện tức thì (trạng thái đơn, thông báo, vị trí thợ).
  const realtime = createRealtimeGateway(server);
  // Tác vụ định kỳ của luồng đơn (tắt bằng SCHEDULER_ENABLED=false).
  // scheduler: có giá trị khi đang bật (để tắt lúc shutdown); null khi bị tắt.
  const scheduler = env.SCHEDULER_ENABLED === 'true' ? startScheduler() : null;
  // Nhật ký thao tác cho ADMIN: nhận log.operation / log.auth, ghi lô vào Redis mỗi 2 giây.
  const activityLog = createActivityLogService();
  // Bắt đầu vòng ghi nhật ký.
  activityLog.start();
  // Mở cổng PORT nhận request; mở xong thì ghi log kèm môi trường, cổng, CORS, mức log.
  server.listen(env.PORT, () =>
    log.info(`API listening on http://localhost:${env.PORT}`, {
      env: env.NODE_ENV, port: env.PORT, corsOrigin: env.CORS_ORIGIN, logLevel: env.LOG_LEVEL }));
  // Không mở được cổng (vd. cổng đã bị chiếm) -> ghi FATAL, đóng kết nối DB/Redis, đặt mã thoát 1 (lỗi).
  server.on('error', async (error) => {
    log.fatal(`Failed to listen on port ${env.PORT}`, error);
    await closeConnections();
    process.exitCode = 1;
  });

  // stopping: cờ "đang tắt" để không chạy shutdown hai lần khi nhận nhiều tín hiệu.
  let stopping = false;
  // Ngừng nhận yêu cầu mới rồi đóng kết nối PostgreSQL/Redis; tối đa chờ 10 giây.
  async function shutdown(signal) {
    // Đã đang tắt -> bỏ qua.
    if (stopping) return;
    // Đánh dấu đang tắt.
    stopping = true;
    // Ghi log tín hiệu nhận được (SIGINT = Ctrl+C, SIGTERM = Docker dừng container).
    log.info(`Received ${signal}, shutting down`);
    // timer: quá 10 giây chưa tắt xong thì ép thoát với mã lỗi 1 (tránh treo mãi).
    const timer = setTimeout(() => {
      log.error('Shutdown exceeded 10s, forcing exit');
      process.exit(1);
    }, 10000);
    // unref: hẹn giờ này không giữ tiến trình sống nếu mọi thứ đã tắt xong sớm.
    timer.unref();
    // Dừng tác vụ định kỳ (?. = chỉ gọi khi scheduler đang bật).
    scheduler?.stop();
    // Đóng Socket.IO, ngắt kết nối realtime của app.
    realtime.close();
    // Ngừng nhận request mới; chờ request đang chạy xong rồi mới dọn dẹp.
    server.close(async () => {
      await activityLog.stop(); // ghi nốt nhật ký còn trong bộ đệm trước khi đóng Redis
      // Đóng PostgreSQL + Redis.
      await closeConnections();
      // Tắt xong trong hạn -> hủy hẹn giờ ép thoát.
      clearTimeout(timer);
      // Ghi log đã dừng.
      log.info('Server stopped');
    });
  }
  // Nghe tín hiệu dừng từ hệ điều hành để tắt êm (không mất dữ liệu đang ghi).
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Không có .catch(), lỗi khởi động thành UnhandledPromiseRejection với stack trace thô.
// Khởi động thất bại -> ghi một dòng FATAL dễ đọc rồi thoát với mã lỗi 1.
bootstrap().catch((error) => {
  AppLogger.bootstrap().child('Bootstrap').fatal('Bootstrap failed', error);
  process.exit(1);
});
