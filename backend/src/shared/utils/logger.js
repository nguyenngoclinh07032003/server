import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from '../../config/env.js';
import { sanitizeLogValue } from './security.js';

export { sanitizeLogValue };

// Giờ Việt Nam UTC+07:00; giữ offset rõ ràng để không nhầm với giờ UTC của DB.
export function vietnamTime(date = new Date()) {
  return new Date(date.getTime() + 7 * 60 * 60 * 1000).toISOString().replace('Z', '+07:00');
}

export const logContext = new AsyncLocalStorage();
const levels = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const allowed = new Set(['userId', 'sessionRef', 'method', 'route', 'status',
  'durationMs', 'operation', 'reason', 'errorType', 'errorCode', 'host', 'port', 'database',
  'schema', 'dbUser', 'poolMax', 'tls', 'expiresIn']);

// Chỉ nhận metadata đã cho phép: không serialize body, header, Error, token hay cấu hình có mật khẩu.
// Khử triệt để CRLF và ANSI escape codes nhằm ngăn chặn hoàn toàn tấn công Log Injection / Log Forging.
export function createLogger({ level = env.LOG_LEVEL, write = line => process.stdout.write(line + '\n') } = {}) {
  function emit(severity, event, fields = {}) {
    if (levels[severity] < levels[level]) return;
    const data = { time: vietnamTime(), level: severity, event: sanitizeLogValue(event) };
    for (const [key, value] of Object.entries({ ...logContext.getStore(), ...fields })) {
      if (allowed.has(key) && ['string', 'number', 'boolean'].includes(typeof value)) {
        data[key] = typeof value === 'string' ? sanitizeLogValue(value) : value;
      }
    }
    // Logger lỗi không được làm gián đoạn nghiệp vụ đăng nhập/thu hồi phiên.
    try { write(JSON.stringify(data)); } catch { /* Bỏ qua lỗi đầu ra log. */ }
  }
  return Object.freeze(Object.fromEntries(['debug', 'info', 'warn', 'error']
    .map(level => [level, (event, fields) => emit(level, event, fields)])));
}
export const logger = createLogger();
// Chỉ ghi tên/mã lỗi, không ghi message/stack chứa câu SQL, tham số hoặc credentials.
export function errorFields(error) {
  const safe = value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(value) ? value : undefined;
  return { errorType: safe(error?.name), errorCode: safe(error?.code) };
}
// Ghi nhận hàm service thành công/thất bại, giữ nguyên giá trị trả về và lỗi ban đầu.
export function loggedService(service, prefix, { log = logger } = {}) {
  return Object.fromEntries(Object.entries(service).map(([name, run]) => [name, async function (...args) {
    const started = performance.now();
    const level = name === 'authenticate' ? 'debug' : 'info';
    log.debug('service.started', { operation: prefix + '.' + name });
    try {
      const result = await run.apply(this, args);
      log[level]('service.succeeded', { operation: prefix + '.' + name,
        userId: result?.account?.user_id ?? result?.user_id,
        durationMs: Math.round(performance.now() - started) });
      return result;
    } catch (error) {
      log[error.status && error.status < 500 ? 'warn' : 'error']('service.failed', {
        operation: prefix + '.' + name, status: error.status, reason: error.code,
        ...errorFields(error), durationMs: Math.round(performance.now() - started) });
      throw error;
    }
  }]));
}
