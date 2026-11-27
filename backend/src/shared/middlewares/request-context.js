import { randomUUID } from 'node:crypto';
import { RequestContextStore } from '../context/request-context.js';
import { logger } from '../utils/logger.js';

/** Chỉ dùng lại request id client gửi lên nếu nó sạch - chống log injection. */
// Regex (mẫu kiểm tra chuỗi): chỉ chữ, số, "_" "-", dài 8-64 ký tự.
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

const DB_TRACE_ROUTES = [
  { method: 'POST', pattern: /^\/api\/v1\/customer\/requests$/, label: 'customer.create' },
  { method: 'POST', pattern: /^\/api\/v1\/customer\/requests\/[^/]+\/quotation-decision$/, label: 'customer.quotation_decision' },
  { method: 'POST', pattern: /^\/api\/v1\/technician\/jobs\/[^/]+\/quotation$/, label: 'technician.quotation' },
  { method: 'GET', pattern: /^\/api\/v1\/customer\/requests\/[^/]+\/tracking$/, label: 'customer.tracking' },
  { method: 'GET', pattern: /^\/api\/v1\/customer\/requests\/[^/]+\/bill$/, label: 'customer.bill' },
  { method: 'GET', pattern: /^\/api\/v1\/customer\/requests\/[^/]+$/, label: 'customer.detail' },
  { method: 'GET', pattern: /^\/api\/v1\/customer-requests\/[^/]+$/, label: 'customer.detail' },
  { method: 'GET', pattern: /^\/api\/v1\/technician\/jobs\/[^/]+\/bill$/, label: 'technician.bill' },
  { method: 'GET', pattern: /^\/api\/v1\/technician\/jobs\/[^/]+$/, label: 'technician.detail' },
];

function databaseTraceRoute(method, path) {
  return DB_TRACE_ROUTES.find((route) => route.method === method && route.pattern.test(path))?.label;
}

/**
 * Mở một scope AsyncLocalStorage cho mỗi request để mọi dòng log sau đó mang requestId,
 * và ghi MỘT dòng truy cập khi request kết thúc.
 *
 * Không bao giờ log body, header hay query string: body đăng nhập chứa mật khẩu thô,
 * query có thể chứa token. Luật "log body trừ /auth/login" chỉ cần quên một route là ghi
 * mật khẩu xuống đĩa. URL chỉ lấy phần path.
 */
// Middleware gắn ở đầu app.js (app.use(requestContext)) nên chạy cho MỌI request.
export function requestContext(req, res, next) {
  res.set('Cache-Control', 'no-store');

  const incoming = req.get('x-request-id');
  const requestId = incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  // Trả lại cho client để FE/tester trích dẫn id khi báo lỗi.
  res.setHeader('X-Request-Id', requestId);

  // hrtime thay cho Date.now(): đơn điệu tăng và độ phân giải nano giây.
  const started = process.hrtime.bigint();
  const requestPath = (req.originalUrl ?? req.url ?? '').split('?')[0];
  const dbTraceRoute = databaseTraceRoute(req.method, requestPath);
  const context = { requestId, ...(dbTraceRoute ? { dbTraceRoute } : {}) };
  let completed = false;

  /**
   * Ghi khi 'finish' (response đã gửi xong) chứ không ghi ở handler: lúc đó
   * res.statusCode chắc chắn là giá trị CUỐI CÙNG, kể cả khi error-handler đã ghi đè.
   * 'close' trước 'finish' nghĩa là client ngắt kết nối giữa chừng -> 499.
   *
   * Callback của sự kiện chạy NGOÀI scope AsyncLocalStorage của request, nên phải mở lại
   * scope bằng chính object context (đã có userId do authenticate gán) để dòng truy cập
   * vẫn mang requestId và userId.
   */
  function finish(aborted = false) {
    if (completed) return;
    completed = true;
    const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0];
    RequestContextStore.run(context, () =>
      logger.http(req.method, path, aborted ? 499 : res.statusCode, durationMs,
        aborted ? { reason: 'client_disconnected' } : undefined),
    );
  }
  res.once('finish', () => finish());
  res.once('close', () => finish(!res.writableFinished));

  RequestContextStore.run(context, () => next());
}
