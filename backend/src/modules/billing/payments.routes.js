import { Router } from 'express';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { verifySepaySignature } from './sepay-signature.js';

const log = logger.child('SePayWebhook');

// POST /payments/sepay/webhook — SePay gọi khi tài khoản nhận tiền có giao dịch.
// Không dùng phiên đăng nhập: xác thực bằng chữ ký HMAC-SHA256 (SEPAY_WEBHOOK_SECRET). Body gốc được app.js giữ ở req.rawBody.
// SePay coi là thành công khi nhận HTTP 200 + {"success": true}; lỗi chữ ký -> 401 (SePay không cần gửi lại).
export function createPaymentWebhookRoutes(service, { secret = service.sepayWebhookSecret ?? env.SEPAY_WEBHOOK_SECRET } = {}) {
  const router = Router();
  router.post('/sepay/webhook', asyncHandler(async (req, res) => {
    if (!secret) throw new AppError(503, 'SEPAY_NOT_CONFIGURED', 'SePay webhook is not configured (SEPAY_WEBHOOK_SECRET).');
    const ok = verifySepaySignature({
      secret, rawBody: req.rawBody, signature: req.get('X-SePay-Signature'), timestamp: req.get('X-SePay-Timestamp'),
    });
    if (!ok) {
      log.warn('Rejected SePay webhook: bad or expired signature');
      throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature.');
    }
    const result = await service.handleSepayWebhook(req.body);
    return res.status(200).json({ success: true, ...result });
  }));
  return router;
}
