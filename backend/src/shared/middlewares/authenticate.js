// Kho ngữ cảnh của từng request: xác thực xong thì ghi user_id vào đây để mọi dòng log của request có userId.
import { RequestContextStore } from '../context/request-context.js';
// Bọc hàm async: lỗi ném ra (vd. token sai) được chuyển về error-handler chung, không làm sập server.
import { asyncHandler } from '../utils/async-handler.js';
// Lớp lỗi chuẩn của dự án: mang mã HTTP (401...) + mã lỗi (UNAUTHENTICATED) để trả cho app.
import { AppError } from '../utils/app-error.js';
// Bộ quyền mặc định theo vai trò; chỉ dùng khi chạy test với sessionService giả.
import { defaultPermissionsForRole } from '../constants/permissions.js';

/**
 * Quyền của tài khoản cho request hiện tại.
 *
 * sessionService thật luôn có permissionsFor() (Redis/PostgreSQL). Nhánh dự phòng chỉ dành
 * cho sessionService giả được inject trong test: dùng ma trận mặc định - đúng bộ dữ liệu
 * migration seed - để test route không phải dựng Redis/DB chỉ để có quyền.
 */
// Lấy danh sách mã quyền của tài khoản; export để realtime.gateway.js (kết nối socket) dùng lại.
export async function loadPermissions(sessionService, account) {
  // Cách chính: sessionService thật tra quyền theo vai trò của tài khoản (cache Redis, lỗi thì đọc PostgreSQL).
  if (typeof sessionService.permissionsFor === 'function') return sessionService.permissionsFor(account);
  // Dự phòng cho test: tài khoản giả đã kèm sẵn mảng permissions thì dùng luôn mảng đó.
  if (Array.isArray(account.permissions)) return account.permissions;
  // Dự phòng cuối: bộ quyền mặc định theo mã vai trò (CUSTOMER, TECHNICIAN...); dấu ?. tránh lỗi khi thiếu role.
  return defaultPermissionsForRole(account.role?.role_code);
}

// Đọc Bearer token, xác thực phiên, gắn tài khoản và quyền hiện tại vào req.auth.
// Middleware = "trạm kiểm tra" chạy trước controller; sessionService là nơi kiểm tra token (JWT + Redis).
export function authenticate(sessionService) {
  // Trả về hàm (req, res, next) mà Express gọi cho mỗi request; bọc asyncHandler để bắt lỗi async.
  return asyncHandler(async (req, _res, next) => {
    // Đã xác thực ở middleware trước trong cùng request (router.use + route): không đọc lại.
    if (req.auth?.account && req.auth.permissions) return next();
    // Chỉ lọc ký tự/độ dài; chữ ký và hạn của JWT do sessionService.authenticate kiểm tra.
    // match: kết quả so header "Authorization: Bearer <token>" với regex (mẫu kiểm tra chuỗi); match[1] là phần token.
    const match = (req.headers.authorization ?? '').match(/^Bearer ([A-Za-z0-9_.-]{1,2048})$/);
    // Không có header hoặc sai dạng -> 401, app hiểu là cần đăng nhập lại.
    if (!match) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in.');
    // account: tài khoản sở hữu token (kiểm chữ ký JWT, phiên còn trong Redis, tài khoản còn ACTIVE); sai thì ném 401.
    const account = await sessionService.authenticate(match[1]);
    // Gắn "ai đang gọi" vào req.auth để controller/service sau dùng (vd. req.auth.account.user_id).
    req.auth = { account, token: match[1] };
    // Ghi user_id vào ngữ cảnh request để dòng log sau đó biết người thao tác.
    RequestContextStore.setUser(account.user_id);
    // Nạp quyền vào Set (tập hợp tra cứu nhanh) để requirePermission kiểm tra bằng .has(code).
    req.auth.permissions = new Set(await loadPermissions(sessionService, account));
    // Hợp lệ hết -> cho request đi tiếp tới trạm sau / controller.
    next();
  });
}

// API đọc công khai: không có token hoặc token hết hạn/sai thì coi như khách (req.auth trống);
// lỗi khác (Redis/DB 503) vẫn trả lỗi, không cho request đi tiếp.
export function authenticateOptional(sessionService) {
  // verify: trạm "có Bearer thì kiểm, không có thì cho qua" (định nghĩa ở dưới).
  const verify = authenticateIfBearer(sessionService);
  // Gọi verify với hàm next tự viết để xem lỗi trả về là gì trước khi cho đi tiếp.
  return (req, res, next) => verify(req, res, (error) => {
    // Lỗi không phải 401 (vd. Redis sập) -> chuyển lỗi về error-handler; không lỗi thì error là undefined -> đi tiếp.
    if (error?.status !== 401) return next(error);
    // Token hỏng/hết hạn (401) -> xóa req.auth, coi như người xem chưa đăng nhập.
    req.auth = undefined;
    // Vẫn cho xem dữ liệu công khai.
    return next();
  });
}

// Logout hỗ trợ Bearer hoặc refresh cookie; Bearer có mặt phải được xác thực.
export function authenticateIfBearer(sessionService) {
  // verify: trạm xác thực bắt buộc ở trên.
  const verify = authenticate(sessionService);
  // Có header Authorization thì bắt buộc kiểm tra; không có thì cho đi tiếp luôn.
  return (req, res, next) => req.headers.authorization ? verify(req, res, next) : next();
}
