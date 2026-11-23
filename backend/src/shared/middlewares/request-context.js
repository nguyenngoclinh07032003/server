// randomUUID: sinh mã ngẫu nhiên duy nhất (UUID) làm mã request khi app không gửi mã hợp lệ.
import { randomUUID } from 'node:crypto';
// Kho ngữ cảnh theo request: giữ requestId (và userId sau khi đăng nhập) cho mọi dòng log.
import { RequestContextStore } from '../context/request-context.js';
// Logger chung: ghi một dòng "truy cập" khi request kết thúc.
import { logger } from '../utils/logger.js';

/** Chỉ dùng lại request id client gửi lên nếu nó sạch - chống log injection. */
// Regex (mẫu kiểm tra chuỗi): chỉ chữ, số, "_" "-", dài 8-64 ký tự.
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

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
  // Cấm trình duyệt/proxy lưu cache phản hồi API (dữ liệu cá nhân, luôn phải lấy mới).
  res.set('Cache-Control', 'no-store');

  // incoming: mã request do app tự gửi ở header X-Request-Id (nếu có).
  const incoming = req.get('x-request-id');
  // requestId: dùng mã của app nếu sạch, không thì tự sinh UUID mới.
  const requestId = incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  // Trả lại cho client để FE/tester trích dẫn id khi báo lỗi.
  res.setHeader('X-Request-Id', requestId);

  // hrtime thay cho Date.now(): đơn điệu tăng và độ phân giải nano giây.
  // started: mốc thời gian lúc nhận request, để tính request chạy mất bao lâu.
  const started = process.hrtime.bigint();
  // context: object ngữ cảnh của request này; authenticate sẽ gán thêm userId vào đây.
  const context = { requestId };
  // completed: cờ chống ghi dòng truy cập hai lần (cả 'finish' và 'close' đều có thể xảy ra).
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
  // aborted = true nghĩa là app ngắt kết nối trước khi nhận xong phản hồi.
  function finish(aborted = false) {
    // Đã ghi rồi thì thôi.
    if (completed) return;
    // Đánh dấu đã ghi.
    completed = true;
    // durationMs: thời gian xử lý (nano giây -> mili giây bằng cách chia 1e6).
    const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
    // path: đường dẫn bỏ phần query sau dấu "?" (query có thể chứa token, không được ghi log).
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0];
    // Mở lại ngữ cảnh request để dòng log có requestId/userId.
    RequestContextStore.run(context, () =>
      // Ghi dòng truy cập: phương thức, đường dẫn, mã trạng thái (499 nếu app ngắt), thời gian.
      logger.http(req.method, path, aborted ? 499 : res.statusCode, durationMs,
        aborted ? { reason: 'client_disconnected' } : undefined),
    );
  }
  // 'finish': phản hồi đã gửi xong -> ghi log bình thường.
  res.once('finish', () => finish());
  // 'close': kết nối đóng; nếu phản hồi chưa gửi xong (writableFinished = false) thì coi là app ngắt.
  res.once('close', () => finish(!res.writableFinished));

  // Chạy phần còn lại của request (các middleware/controller sau) bên trong ngữ cảnh này.
  RequestContextStore.run(context, () => next());
}
