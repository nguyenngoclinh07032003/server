import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { limitUserAction } from '../../shared/middlewares/rate-limit.js';

// Chỉ CUSTOMER đã đăng nhập; customer luôn lấy theo user_id của phiên, không lấy từ body/URL.
// Hàm dùng chung để tạo router đã gắn sẵn 2 lớp kiểm tra (đăng nhập + đúng vai trò khách).
function customerRouter(sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  router.use(requireAnyRole('CUSTOMER'));
  return router;
}
// user_id của khách đang đăng nhập.
const me = (req) => req.auth.account.user_id;

// GET /customer/loyalty?page=&limit=
// Tạo API màn "Điểm thưởng" (routes.js gắn ở /api/v1/customer/loyalty).
export function createLoyaltyRoutes(service, sessionService) {
  const router = customerRouter(sessionService);
  // Số dư điểm, hạng và sổ điểm.
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'LOYALTY_RETRIEVED', message: 'Loyalty points retrieved.', data: await service.getSummary(me(req), req.query) })));
  return router;
}

// GET /customer/vouchers (ví), GET /customer/vouchers/catalog, POST /customer/vouchers/redeem
// Tạo API màn "Ví voucher" (routes.js gắn ở /api/v1/customer/vouchers).
export function createVoucherRoutes(service, sessionService) {
  const router = customerRouter(sessionService);
  // Ví voucher của khách (lọc theo status).
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'VOUCHER_WALLET_RETRIEVED', message: 'Voucher wallet retrieved.', data: await service.listWallet(me(req), req.query) })));
  // Mã công khai và các mẫu đổi điểm đang mở.
  router.get('/catalog', asyncHandler(async (_req, res) =>
    success(res, { code: 'VOUCHER_CATALOG_RETRIEVED', message: 'Offers retrieved.', data: await service.listCatalog() })));
  // Đổi điểm lấy voucher (có giới hạn tần suất theo người dùng).
  router.post('/redeem', limitUserAction(sessionService, 'redeem-points'), asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'POINTS_REDEEMED', message: 'Points redeemed.', data: await service.redeem(me(req), req.body) })));
  return router;
}
