// Router của Express: đối tượng gom các đường dẫn API (URL) và hàm xử lý tương ứng.
import { Router } from 'express';
// Middleware kiểm tra đăng nhập: đọc access token ở header Authorization, hợp lệ thì gắn req.auth (ai đang gọi).
import { authenticate } from '../../shared/middlewares/authenticate.js';
// Middleware kiểm tra vai trò: người gọi phải thuộc một trong các vai trò cho phép, không thì trả 403.
import { requireAnyRole } from '../../shared/middlewares/authorize.js';
// Bọc hàm async: nếu service ném lỗi thì chuyển lỗi về error-handler chung (không làm sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';
// Middleware giới hạn số lần thao tác của một tài khoản (đếm trên Redis), vượt quá thì trả 429.
import { limitUserAction } from '../../shared/middlewares/rate-limit.js';

// Chỉ CUSTOMER đã đăng nhập; customer luôn lấy theo user_id của phiên, không lấy từ body/URL.
// Hàm dùng chung để tạo router đã gắn sẵn 2 lớp kiểm tra (đăng nhập + đúng vai trò khách).
function customerRouter(sessionService) {
  // Tạo router rỗng.
  const router = Router();
  // Mọi API bên dưới bắt buộc đăng nhập; thiếu hoặc hết hạn token -> 401.
  router.use(authenticate(sessionService));
  // Chỉ tài khoản vai trò CUSTOMER mới được dùng điểm/voucher; thợ hay nhân viên -> 403.
  router.use(requireAnyRole('CUSTOMER'));
  // Trả router để hai hàm bên dưới gắn API vào.
  return router;
}
// me(req): lấy id tài khoản đang đăng nhập từ token (req.auth), không tin id do app gửi lên.
const me = (req) => req.auth.account.user_id;

// GET /customer/loyalty?page=&limit=
// Tạo API màn "Điểm thưởng" (routes.js gắn ở /api/v1/customer/loyalty).
export function createLoyaltyRoutes(service, sessionService) {
  // Router đã có sẵn kiểm tra đăng nhập + vai trò khách.
  const router = customerRouter(sessionService);
  // GET /customer/loyalty: số dư điểm, hạng hiện tại, hạng kế tiếp và lịch sử điểm (page, limit để phân trang).
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'LOYALTY_RETRIEVED', message: 'Loyalty points retrieved.', data: await service.getSummary(me(req), req.query) })));
  // Trả router để routes.js gắn vào /customer/loyalty.
  return router;
}

// GET /customer/vouchers (ví), GET /customer/vouchers/catalog, POST /customer/vouchers/redeem
// Tạo API màn "Ví voucher" (routes.js gắn ở /api/v1/customer/vouchers).
export function createVoucherRoutes(service, sessionService) {
  // Router đã có sẵn kiểm tra đăng nhập + vai trò khách.
  const router = customerRouter(sessionService);
  // GET /customer/vouchers?status=: các mã trong ví của khách (mặc định chỉ mã còn dùng được).
  router.get('/', asyncHandler(async (req, res) =>
    success(res, { code: 'VOUCHER_WALLET_RETRIEVED', message: 'Voucher wallet retrieved.', data: await service.listWallet(me(req), req.query) })));
  // GET /customer/vouchers/catalog: mã công khai và các ưu đãi đổi điểm đang mở (không cần biết ai gọi nên dùng _req).
  router.get('/catalog', asyncHandler(async (_req, res) =>
    success(res, { code: 'VOUCHER_CATALOG_RETRIEVED', message: 'Offers retrieved.', data: await service.listCatalog() })));
  // POST /customer/vouchers/redeem: đổi điểm lấy voucher; giới hạn số lần bấm (redeem-points) để chống spam.
  // status: 201 vì tạo mới một mã trong ví.
  router.post('/redeem', limitUserAction(sessionService, 'redeem-points'), asyncHandler(async (req, res) =>
    success(res, { status: 201, code: 'POINTS_REDEEMED', message: 'Points redeemed.', data: await service.redeem(me(req), req.body) })));
  // Trả router để routes.js gắn vào /customer/vouchers.
  return router;
}
