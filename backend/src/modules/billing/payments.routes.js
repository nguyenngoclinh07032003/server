import { Router } from 'express';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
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
  const router = Router();
  router.post('/payos/webhook', asyncHandler(async (req, res) => {
    if (!checksumKey) throw new AppError(503, 'PAYOS_NOT_CONFIGURED', 'payOS webhook is not configured (PAYOS_CHECKSUM_KEY).');
    const body = req.body ?? {};
    if (!verifyPayosSignature(body.data, body.signature, checksumKey)) {
      log.warn('Rejected payOS webhook: bad signature');
      throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature.');
    }
    const result = await service.handlePayosWebhook(body);
    return res.status(200).json({ success: true, ...result });
  }));
  return router;
}
