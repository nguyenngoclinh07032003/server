import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { limitUserAction } from '../../shared/middlewares/rate-limit.js';

// Chỉ CUSTOMER đã đăng nhập; customer luôn lấy theo user_id của phiên, không lấy từ body/URL.
function customerRouter(sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyRole('CUSTOMER'));
  return router;
}
const me = (req) => req.auth.account.user_id;

// GET /customer/loyalty?page=&limit=
export function createLoyaltyRoutes(service, sessionService) {
  const router = customerRouter(sessionService);
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'LOYALTY_RETRIEVED', message: 'Đã tải điểm thưởng.', data: await service.getSummary(me(req), req.query) })));
  return router;
}

// GET /customer/vouchers (ví), GET /customer/vouchers/catalog, POST /customer/vouchers/redeem
export function createVoucherRoutes(service, sessionService) {
  const router = customerRouter(sessionService);
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'VOUCHER_WALLET_RETRIEVED', message: 'Đã tải ví voucher.', data: await service.listWallet(me(req), req.query) })));
  router.get('/catalog', asyncHandler(async (_req, res) =>
    success(res, { code: 'VOUCHER_CATALOG_RETRIEVED', message: 'Đã tải danh sách ưu đãi.', data: await service.listCatalog() })));
  router.post('/redeem', limitUserAction(sessionService, 'redeem-points'), asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'POINTS_REDEEMED', message: 'Đổi điểm thành công.', data: await service.redeem(me(req), req.body) })));
  return router;
}
