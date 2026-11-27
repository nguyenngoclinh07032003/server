import pino from 'pino';
import { RequestContextStore } from '../context/request-context.js';
import { redact, redactText } from '../utils/redact.js';
import { buildPrettyStream } from './log-formatter.js';
import { ActivitySink } from './activity-sink.js';

// File này KHÔNG import config/env.js: server.js cần một logger dùng được ngay cả khi
// cấu hình .env sai và env.js ném lỗi lúc import (xem AppLogger.bootstrap()).

/** Giờ Việt Nam UTC+07:00; giữ offset rõ ràng để không nhầm với giờ UTC của DB. */
export function vietnamTime(date = new Date()) {
  return new Date(date.getTime() + 7 * 60 * 60 * 1000).toISOString().replace('Z', '+07:00');
}

/** Thời gian đã trôi qua (ms) từ một mốc `process.hrtime.bigint()`. */
export const elapsedMs = (started) => Number(process.hrtime.bigint() - started) / 1e6;

/** Chậm hơn mức này thì performance() ghi warn thay vì debug. */
const SLOW_MS = 1000;

/**
 * meta gọn cho nhật ký thao tác: đã che dữ liệu nhạy cảm, chỉ giữ giá trị đơn (ID, mã, cờ),
 * tối đa 12 khóa, chuỗi tối đa 100 ký tự. Mảng / object lồng nhau bị bỏ để dòng nhật ký nhỏ.
 */
function activityMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const out = {};
  for (const [key, value] of Object.entries(redact(meta) ?? {})) {
    if (Object.keys(out).length >= 12) break;
    if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string') out[key] = value.slice(0, 100);
  }
  return Object.keys(out).length ? out : null;
}

export const CRUD_OPERATIONS = Object.freeze(['CREATE', 'READ', 'UPDATE', 'DELETE', 'RESTORE']);
export const SQL_OPERATIONS = Object.freeze(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
export const CACHE_ACTIONS = Object.freeze(['HIT', 'MISS', 'SET', 'DELETE']);
export const TX_ACTIONS = Object.freeze(['BEGIN', 'COMMIT', 'ROLLBACK']);

/**
 * Danh sách ĐÓNG các sự kiện audit. JavaScript không có union type như TypeScript, nên
 * auth() kiểm tra lúc chạy: action ngoài danh sách vẫn được ghi (không làm hỏng nghiệp
 * vụ) nhưng bị gắn cờ unknownAction để phát hiện lỗi gõ khi review log.
 */
export const AUTH_ACTIONS = Object.freeze([
  'LOGIN_SUCCESS',
  'LOGIN_FAILED',
  'LOGIN_RATE_LIMITED',
  'LOGOUT',
  'LOGOUT_ALL',
  'REFRESH',
  'REFRESH_REUSE',
  'REFRESH_REJECTED',
  'REFRESH_BLOCKED',
  'SIGNUP',
  'SIGNUP_RATE_LIMITED',
  'PASSWORD_CHANGED',
  'PASSWORD_RESET_REQUESTED',
  'PASSWORD_RESET_SKIPPED',
  'PASSWORD_RESET_THROTTLED',
  'PASSWORD_RESET_LOCKED',
  'PASSWORD_RESET_EMAIL_FAILED',
  'PASSWORD_RESET',
  'PASSWORD_REHASHED',
  'EMAIL_VERIFICATION_SENT',
  'EMAIL_VERIFICATION_SEND_FAILED',
  'EMAIL_VERIFIED',
  'EMAIL_VERIFICATION_FAILED',
  'ACCOUNT_CREATED',
  'ACCOUNT_STATUS_CHANGED',
  'ACCOUNT_DELETED',
  'SESSION_STORAGE_FAILED',
  'ROLE_CREATED',
  'ROLE_UPDATED',
  'ROLE_DELETED',
  'ROLE_PERMISSIONS_CHANGED',
]);
const AUTH_ACTION_SET = new Set(AUTH_ACTIONS);

/** Tên level kiểu Nest/console được ánh xạ sang tên level của pino. */
const LEVEL_MAP = Object.freeze({
  log: 'info',
  info: 'info',
  error: 'error',
  warn: 'warn',
  debug: 'debug',
  verbose: 'trace',
  trace: 'trace',
  fatal: 'fatal',
});

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !(value instanceof Error) && !Array.isArray(value);

/**
 * Cấu hình pino dùng chung cho mọi logger.
 *
 * formatters.log chạy trên OBJECT log (không phải chuỗi message), nên mọi trường có cấu
 * trúc - kể cả mọi thứ dưới `meta` và `err` - đều đi qua redact(). Đây là thứ chặn một
 * repository lỡ ghi cả dòng user có password_hash.
 *
 * hooks.logMethod lọc riêng chuỗi message (formatters.log không nhận message), bắt JWT,
 * refresh token hay `//user:pass@` bị dán tay vào message, và khử CR/LF chống log forging.
 */
function buildOptions({ level, pretty }) {
  return {
    level,
    base: null,
    messageKey: 'msg',
    timestamp: () => `,"time":"${vietnamTime()}"`,
    // formatters.log đã chuyển Error thành { name, message, code, stack } qua redact();
    // serializer err mặc định của pino chạy SAU đó sẽ ghi sai type thành "Object".
    serializers: { err: (value) => value },
    formatters: {
      // JSON production ghi level dạng chữ cho dễ grep; pretty cần số để chọn màu.
      ...(pretty ? {} : { level: (label) => ({ level: label }) }),
      log: (object) => {
        const out = {};
        for (const [key, value] of Object.entries(object)) out[key] = redact(value);
        return out;
      },
    },
    hooks: {
      logMethod(args, method) {
        const scrubbed = args.map((arg) => (typeof arg === 'string' ? redactText(arg) : arg));
        method.apply(this, scrubbed);
      },
    },
  };
}

/**
 * Logger của ứng dụng.
 *
 * Mỗi service tạo MỘT logger con lúc khởi tạo: `const log = logger.child('SessionService')`.
 * Mọi dòng log tự có:
 *   requestId  từ AsyncLocalStorage, do middleware requestContext gán
 *   userId     từ AsyncLocalStorage, do middleware authenticate gán
 *
 * Hai giá trị này được ghép LÚC GHI, không phải lúc child(): logger con được tạo một lần
 * cho mỗi service nhưng phục vụ mọi request, gắn cứng vào child sẽ đóng dấu requestId của
 * request đầu tiên lên mọi dòng sau đó.
 *
 * Cách gọi:
 *   log.info('Postgres connected', { host, port })     message + meta
 *   log.error('Failed to send email', error)           message + Error (có stack, đã che)
 *   log.error(error)                                   Error, message lấy từ error.message
 *   log.info({ msg: 'API started', port })             object: msg là message, còn lại vào meta
 */
export class AppLogger {
  #pino;
  #context;

  constructor(pinoInstance, context) {
    this.#pino = pinoInstance;
    this.#context = context;
  }

  /**
   * pino-pretty được truyền làm STREAM đích, không bao giờ là `transport` (xem
   * log-formatter.js). JSON mode ghi qua process.stdout để Docker/Caddy thu log như cũ.
   *
   * @param {{ level?: string, pretty?: boolean, destination?: { write(line: string): unknown } }} [options]
   */
  static create({ level = 'info', pretty = false, destination } = {}) {
    const options = buildOptions({ level, pretty });
    const stream = pretty ? buildPrettyStream(destination ? { destination } : {}) : (destination ?? process.stdout);
    return new AppLogger(pino(options, stream));
  }

  /**
   * Logger dùng được TRƯỚC khi cấu hình hợp lệ - cho .catch() quanh bootstrap trong
   * server.js, khi env.js ném lỗi hoặc PostgreSQL/Redis không kết nối được.
   */
  static bootstrap() {
    // Đọc thẳng process.env (dotenv đã nạp .env trước bước validate của env.js), cùng quy tắc
    // với env.js: LOG_PRETTY nếu có, không thì development -> pretty.
    const { LOG_PRETTY, NODE_ENV = 'development' } = process.env;
    const pretty = LOG_PRETTY === 'true' || LOG_PRETTY === 'false' ? LOG_PRETTY === 'true' : NODE_ENV === 'development';
    return AppLogger.create({ level: 'info', pretty });
  }

  /** Logger gắn tên class/module. Một cái cho mỗi service, tạo một lần. */
  child(context) {
    return new AppLogger(this.#pino, context);
  }

  get level() {
    return this.#pino.level;
  }

  // Level có đang bật không; nhận cả tên kiểu Nest (log, verbose).
  isLevelEnabled(level) {
    return this.#pino.isLevelEnabled(LEVEL_MAP[level] ?? level);
  }

  // --------------------------------------------------------------- mức log cơ bản

  log(message, extra) { this.#write('log', message, extra); }

  /** Bí danh của log(): cùng MỘT level, không phải hai. */
  info(message, extra) { this.#write('info', message, extra); }

  warn(message, extra) { this.#write('warn', message, extra); }

  error(message, extra) { this.#write('error', message, extra); }

  debug(message, extra) { this.#write('debug', message, extra); }

  verbose(message, extra) { this.#write('verbose', message, extra); }

  trace(message, extra) { this.#write('trace', message, extra); }

  fatal(message, extra) { this.#write('fatal', message, extra); }

  // ------------------------------------------------------------------ [TAG] helpers

  /**
   * Một điểm có tên trong luồng nhiều bước. Nhãn là chuỗi, không đánh số: chèn một bước
   * ở giữa sẽ phải đánh số lại mọi bước sau, và số thì không grep được còn
   * 'verify-password' thì được. Liên kết các bước nhờ requestId mà dòng nào cũng có.
   */
  step(label, meta) {
    this.#emit('debug', { tag: 'STEP', meta }, `[STEP] ${label}`);
  }

  /**
   * Dữ liệu nghiệp vụ thay đổi thành công - gọi SAU KHI transaction commit, không gọi bên
   * trong callback transaction (commit lỗi thì dòng log sẽ nói sai).
   * `entity` là tên bảng trong schema hrmss; `meta.action` (nếu có) được in vào message.
   *
   *   log.operation('UPDATE', 'service_request', { action: 'cancel', requestId: 15 })
   *   -> [UPDATE] service_request | cancel
   */
  operation(operation, entity, meta, durationMs) {
    const action = typeof meta?.action === 'string' ? ` | ${meta.action}` : '';
    this.#emit(
      'log',
      { tag: 'OPERATION', meta: { operation, entity, ...meta }, durationMs },
      `[${operation}] ${entity}${action}${durationMs === undefined ? '' : ` | ${durationMs.toFixed(1)}ms`}`,
    );
    // Nhật ký thao tác cho ADMIN (GET /admin/activity-logs).
    ActivitySink.emit({ type: 'OPERATION', action: operation, entity, meta: activityMeta(meta) });
  }

  // [DATABASE] số dòng của một câu truy vấn, mức debug.
  database(operation, table, rows, durationMs) {
    this.#emit(
      'debug',
      { tag: 'DATABASE', meta: { operation, table, rows }, durationMs },
      `[DATABASE] ${operation} ${table} | Rows: ${rows}` +
        (durationMs === undefined ? '' : ` | ${durationMs.toFixed(1)}ms`),
    );
  }

  /**
   * Sự kiện xác thực luôn ở mức INFO hoặc WARN, không bao giờ DEBUG: đây là audit trail,
   * mà audit trail biến mất ngoài môi trường dev thì không còn là audit trail.
   *
   * Truyền user_id - KHÔNG BAO GIỜ truyền email/SĐT/username người dùng gõ vào. Log đăng
   * nhập thất bại theo email vừa là PII vừa là danh sách dò tài khoản cho ai đọc được log.
   * Tài khoản không tồn tại thì truyền '-'.
   *
   * @param {string} action một giá trị trong AUTH_ACTIONS
   * @param {number | string} user user_id hoặc '-'
   * @param {string} [detail] lý do ngắn, ví dụ 'invalid_credentials'
   * @param {{ level?: 'info' | 'warn' | 'error', meta?: object }} [options]
   */
  auth(action, user, detail, { level = 'info', meta } = {}) {
    const known = AUTH_ACTION_SET.has(action);
    this.#emit(
      level,
      { tag: 'AUTH', meta: { action, user, ...(known ? {} : { unknownAction: true }), ...meta } },
      `[AUTH] ${action} | User: ${user}${detail === undefined ? '' : ` | ${detail}`}`,
    );
    ActivitySink.emit({
      type: 'AUTH', action, entity: null, level,
      subject_id: user === '-' || user == null ? null : String(user),
      detail: detail === undefined ? null : redactText(String(detail)).slice(0, 200),
      meta: activityMeta(meta),
    });
  }

  // [CACHE] HIT / MISS / SET / DELETE, mức debug. Không đưa dữ liệu nhạy cảm vào key.
  cache(action, key) {
    this.#emit('debug', { tag: 'CACHE', meta: { action, key } }, `[CACHE] ${action} | Key: ${key}`);
  }

  /**
   * Cho một thao tác nặng cụ thể, không phải mọi handler - dòng truy cập HTTP đã có
   * durationMs của từng request, thêm một dòng nữa mỗi request chỉ là nhiễu.
   */
  databaseTrace(route, queryId, operation, tables, durationMs) {
    const tableLabel = tables.length ? tables.join(',') : 'unknown-table';
    this.#emit(
      'info',
      { tag: 'DB_QUERY', meta: { route, queryId, operation, tables }, durationMs },
      '[DB_QUERY] ' + route + ' ' + operation + ' ' + tableLabel + ' ' + queryId + ' | ' + durationMs.toFixed(1) + 'ms',
    );
  }

  performance(operation, durationMs) {
    this.#emit(
      durationMs > SLOW_MS ? 'warn' : 'debug',
      { tag: 'PERFORMANCE', meta: { operation }, durationMs },
      `[PERFORMANCE] ${operation} took ${durationMs.toFixed(1)}ms`,
    );
  }

  /**
   * Dòng truy cập mỗi request. Bốn trường nằm ở TOP LEVEL, không ở `meta`: log-formatter
   * tìm `method` + `url` ở đó để chuyển sang bố cục cột. Không có message - các cột chính
   * là message. 5xx ghi error, 4xx ghi warn để lọc theo level vẫn thấy request lỗi.
   */
  http(method, url, statusCode, durationMs, meta) {
    const level = statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'info';
    this.#safe(() =>
      this.#pino[level]({ ...this.#base(), context: undefined, method, url, statusCode, durationMs, meta }),
    );
  }

  // [TRANSACTION] BEGIN / COMMIT ở mức debug; ROLLBACK lên warn.
  transaction(action, name, durationMs) {
    this.#emit(
      action === 'ROLLBACK' ? 'warn' : 'debug',
      { tag: 'TRANSACTION', meta: { action, name }, durationMs },
      `[TRANSACTION] ${action} | ${name}${durationMs === undefined ? '' : ` | ${durationMs.toFixed(1)}ms`}`,
    );
  }

  // ------------------------------------------------------------------------ nội bộ

  /**
   * Dữ liệu có cấu trúc nằm dưới MỘT key `meta`, mà log-formatter để trong `ignore`. Đặt
   * ở top level thì ở dev chúng bị in hai lần: một lần trong câu, một lần thành khối JSON
   * cuối dòng. JSON production vẫn giữ đủ.
   */
  #emit(level, payload, message) {
    this.#safe(() => this.#pino[LEVEL_MAP[level]]({ ...this.#base(), ...payload }, message));
  }

  // Ghi cho các hàm level cơ bản; chấp nhận (chuỗi, meta | Error), (Error, meta | chuỗi) hoặc (object có msg).
  #write(level, message, extra) {
    const pinoLevel = LEVEL_MAP[level];
    const payload = this.#base();

    if (message instanceof Error) {
      const meta = isPlainObject(extra) ? extra : undefined;
      const text = typeof extra === 'string' ? extra : message.message;
      this.#safe(() => this.#pino[pinoLevel]({ ...payload, err: message, meta }, text));
      return;
    }

    if (typeof message === 'string') {
      if (extra instanceof Error) {
        this.#safe(() => this.#pino[pinoLevel]({ ...payload, err: extra }, message));
      } else if (isPlainObject(extra)) {
        // Cho phép log.error('msg', { err, port }) - err được tách ra để pretty in stack.
        const { err, ...meta } = extra;
        this.#safe(() =>
          this.#pino[pinoLevel](
            { ...payload, ...(err === undefined ? {} : { err }), meta: Object.keys(meta).length ? meta : undefined },
            message,
          ),
        );
      } else {
        this.#safe(() => this.#pino[pinoLevel](payload, message));
      }
      return;
    }

    /**
     * Truyền object thay vì chuỗi, ví dụ log.info({ msg: 'API started', port }):
     * `msg` thành message, phần còn lại vào `meta`, để dòng pretty đọc như một câu thay vì
     * một khối JSON thô.
     */
    if (isPlainObject(message)) {
      // `tag` được nâng lên top level để log-formatter tô màu [TAG] như các helper.
      const { msg, err, tag, ...rest } = message;
      this.#safe(() =>
        this.#pino[pinoLevel](
          { ...payload, ...(tag === undefined ? {} : { tag }), ...(err === undefined ? {} : { err }), meta: rest },
          typeof msg === 'string' ? msg : JSON.stringify(redact(rest)),
        ),
      );
      return;
    }

    this.#safe(() => this.#pino[pinoLevel](payload, String(message)));
  }

  /** requestId / userId, đọc mới mỗi lần ghi. */
  #base() {
    const ctx = RequestContextStore.get();
    return { context: this.#context, requestId: ctx?.requestId, userId: ctx?.userId };
  }

  /** Lỗi ghi log (đĩa đầy, stream đóng) không được làm gián đoạn nghiệp vụ. */
  #safe(work) {
    try {
      work();
    } catch {
      /* Bỏ qua lỗi đầu ra log. */
    }
  }
}
