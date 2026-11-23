// Router của Express: gom đường dẫn API và hàm xử lý.
import { Router } from 'express';
// env: biến môi trường đã kiểm tra (ở đây cần PAYOS_CHECKSUM_KEY = khóa bí mật để kiểm chữ ký payOS).
import { env } from '../../config/env.js';
// Bọc hàm async: lỗi ném ra được chuyển về error-handler chung (không làm sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// AppError: lỗi có mã HTTP + mã lỗi rõ ràng (vd. 401 INVALID_SIGNATURE) để trả về cho bên gọi.
import { AppError } from '../../shared/utils/app-error.js';
// logger: ghi log có cấu trúc (JSON) của backend.
import { logger } from '../../shared/utils/logger.js';
// Hàm kiểm chữ ký HMAC-SHA256 của payOS: chứng minh webhook thật sự do payOS gửi, không phải kẻ giả mạo.
import { verifyPayosSignature } from './payos-client.js';

// Logger con gắn nhãn "PayOSWebhook" để dễ lọc log của webhook.
const log = logger.child('PayOSWebhook');

// POST /payments/payos/webhook — payOS gọi khi link thanh toán nhận được tiền chuyển khoản.
// Không dùng phiên đăng nhập: xác thực bằng chữ ký HMAC-SHA256 của object "data" với PAYOS_CHECKSUM_KEY
// (payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature). payOS coi là đã nhận khi được HTTP 2XX;
// sai chữ ký -> 401. Lúc đăng ký URL, payOS gửi một webhook thử (orderCode mẫu) -> service trả UNKNOWN_PAYMENT, vẫn 200.
// service: billing service; checksumKey: khóa kiểm chữ ký — mặc định lấy từ service, không có thì lấy từ .env
// (test có thể truyền khóa riêng).
export function createPaymentWebhookRoutes(service, { checksumKey = service.payosChecksumKey ?? env.PAYOS_CHECKSUM_KEY } = {}) {
  // Router rỗng để gắn API webhook (routes.js gắn ở /payments).
  const router = Router();
  // POST /payments/payos/webhook: payOS gọi vào đây mỗi khi có tiền chuyển vào link thanh toán.
  router.post('/payos/webhook', asyncHandler(async (req, res) => {
    // Chưa cấu hình khóa payOS -> không thể kiểm chữ ký nên từ chối luôn (503 = dịch vụ chưa sẵn sàng).
    if (!checksumKey) throw new AppError(503, 'PAYOS_NOT_CONFIGURED', 'payOS webhook is not configured (PAYOS_CHECKSUM_KEY).');
    // body: nội dung payOS gửi { code, desc, data, signature }; thiếu body thì dùng object rỗng để không lỗi khi đọc.
    const body = req.body ?? {};
    // Tự tính lại chữ ký từ body.data bằng khóa bí mật rồi so với body.signature; không khớp = webhook giả / bị sửa.
    if (!verifyPayosSignature(body.data, body.signature, checksumKey)) {
      // Ghi cảnh báo để biết có người gửi webhook giả (không ghi body vào log).
      log.warn('Rejected payOS webhook: bad signature');
      // Trả 401: không ghi nhận đồng tiền nào từ webhook sai chữ ký.
      throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature.');
    }
    // Chữ ký đúng -> giao cho service ghi nhận khoản thanh toán (đủ / thiếu / dư, chống trùng, nghiệm thu tự động).
    const result = await service.handlePayosWebhook(body);
    // Luôn trả 200 kèm kết quả: payOS thấy 2XX mới coi là đã gửi thành công, không gửi lại.
    return res.status(200).json({ success: true, ...result });
  }));
  // Trả router để routes.js gắn vào /payments.
  return router;
}
