import { logger, errorFields } from './shared/utils/logger.js';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { sequelize } from './config/sequelize.js';
import { redis } from './config/redis.js';
import { checkConnections } from './config/connections.js';
// Khởi động API tại cổng được cấu hình trong môi trường.
await checkConnections();
const server=createApp().listen(env.PORT,()=>logger.info('server.started', { port: env.PORT }));
server.on('error', async error => {
  logger.error('server.failed', { port: env.PORT, ...errorFields(error) });
  await Promise.allSettled([sequelize.close(), redis.isOpen ? redis.quit() : Promise.resolve()]);
  process.exitCode = 1;
});
let stopping=false;
// Ngừng nhận yêu cầu mới rồi đóng kết nối PostgreSQL/Redis; tối đa chờ 10 giây.
async function shutdown() {
  if(stopping)return;stopping=true;
  logger.info('server.stopping');
  const timer=setTimeout(()=>process.exit(1),10000);timer.unref();
  server.close(async()=>{
    await Promise.allSettled([sequelize.close(),redis.isOpen?redis.quit():Promise.resolve()]);
    clearTimeout(timer);
    logger.info('server.stopped');
  });
}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
