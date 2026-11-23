// Router của Express: đối tượng gom các đường dẫn API (URL) và hàm xử lý tương ứng.
import { Router } from 'express';
// Hàm tạo controller "tài khoản": đăng ký, sửa hồ sơ, đổi mật khẩu, tự xóa tài khoản, mã OTP email.
import { createAuthController } from './auth.controller.js';
// Hàm tạo controller "phiên đăng nhập": login, làm mới token, logout, quên/đặt lại mật khẩu, /me.
import { createSessionController } from './session.controller.js';
// authenticate: bắt buộc có access token hợp lệ ở header Authorization, sai/thiếu -> 401.
// authenticateIfBearer: chỉ kiểm tra token khi request CÓ gửi Bearer, không gửi thì cho đi tiếp.
import { authenticate, authenticateIfBearer } from '../../shared/middlewares/authenticate.js';
// Middleware chống CSRF (trang web lạ lợi dụng cookie): chỉ cho Origin nằm trong danh sách cho phép.
import { checkAuthOrigin } from './refresh-cookie.js';
// Bọc hàm async: nếu có lỗi thì chuyển về error-handler chung (không làm treo/sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Middleware giới hạn số lần thử (rate limit) theo tài khoản, đếm trong Redis; vượt quá -> 429.
import { limitUserAction } from '../../shared/middlewares/rate-limit.js';

// Khai báo tuyến xác thực, kiểm tra Origin và phiên trước khi gọi controller.
// service: nghiệp vụ tài khoản (auth.service); sessionService: nghiệp vụ phiên/token (session.service).
export function createAuthRoutes(service, sessionService) {
  // Tạo router rỗng để gắn các API auth; routes.js gắn router này ở /api/v1/auth.
  const router = Router();
  // controller cần cả sessionService để đăng xuất mọi thiết bị sau khi đổi mật khẩu / xóa tài khoản.
  const controller = createAuthController(service, sessionService);
  // session: controller xử lý đăng nhập, làm mới token, đăng xuất.
  const session = createSessionController(sessionService);

  // Giới hạn tần suất theo IP trước khi service băm mật khẩu.
  // limitSignup là middleware chạy trước controller.signup; req.ip = địa chỉ IP của người gọi.
  const limitSignup = asyncHandler(async (req, _res, next) => {
    // Hỏi Redis IP này còn lượt đăng ký không (tối đa 10 lần/giờ); hết lượt thì ném lỗi 429.
    await sessionService.allowSignup(req.ip);
    // Còn lượt thì cho request đi tiếp tới bước sau (controller.signup).
    next();
  });

  // Validation dữ liệu đầu vào được xử lý tại service, không đặt tại route.
  // POST /auth/signup: khách tạo tài khoản mới (đi qua bộ giới hạn IP trước).
  router.post('/signup', limitSignup, controller.signup);
  // POST /auth/register: tên gọi khác của /signup, giữ để app/web gọi tên nào cũng chạy.
  router.post('/register', limitSignup, controller.signup);
  // POST /auth/login: đăng nhập bản WEB; refresh token được cất vào cookie HttpOnly.
  router.post('/login', checkAuthOrigin, session.login);
  // POST /auth/refresh: web xin access token mới bằng refresh cookie (access token chỉ sống 15 phút).
  router.post('/refresh', checkAuthOrigin, session.refresh);
  // GET /auth/profile: trả hồ sơ cá nhân (họ tên, SĐT, ảnh...) của người đang đăng nhập.
  router.get('/profile', authenticate(sessionService), session.profile);
  // GET /auth/me: trả tài khoản + hồ sơ + danh sách quyền; app gọi để biết ai đang đăng nhập.
  router.get('/me', authenticate(sessionService), session.me);
  // PATCH /auth/me/profile: người dùng tự sửa họ tên, SĐT, ảnh đại diện của mình.
  router.patch('/me/profile', authenticate(sessionService), controller.updateProfile);
  // POST /auth/change-password: đổi mật khẩu (tối đa 5 lần/15 phút/tài khoản), xong thì đăng xuất mọi thiết bị.
  router.post('/change-password', authenticate(sessionService), limitUserAction(sessionService, 'change-password'), controller.changePassword);
  // (App) Khách tự xóa tài khoản (xóa mềm), cần nhập lại mật khẩu.
  // DELETE /auth/me: giới hạn 5 lần/15 phút/tài khoản để chống dò mật khẩu.
  router.delete('/me', authenticate(sessionService), limitUserAction(sessionService, 'delete-account'), controller.deleteOwnAccount);
  // Quên mật khẩu (không cần đăng nhập): gửi mã OTP qua email rồi đặt mật khẩu mới bằng mã đó.
  // POST /auth/forgot-password: nhập username/email để nhận mã OTP 6 số qua email.
  router.post('/forgot-password', checkAuthOrigin, session.forgotPassword);
  // POST /auth/reset-password: gửi mã OTP + mật khẩu mới để đặt lại mật khẩu.
  router.post('/reset-password', checkAuthOrigin, session.resetPassword);

  // Xác thực địa chỉ Email bằng mã OTP 6 chữ số trước khi cho phép đặt lịch dịch vụ
  // GET /auth/email-verification/status: cho biết email của tài khoản đã xác thực hay chưa.
  router.get('/email-verification/status', authenticate(sessionService), controller.emailVerificationStatus);
  // otpSend: giới hạn gửi mã OTP 3 lần/15 phút/tài khoản (chống spam hộp thư).
  const otpSend = limitUserAction(sessionService, 'email-otp-send');
  // otpVerify: giới hạn nhập mã OTP 10 lần/15 phút/tài khoản (chống đoán mò mã 6 số).
  const otpVerify = limitUserAction(sessionService, 'email-otp-verify');
  // POST /auth/email-verification/send: gửi mã OTP tới email của tài khoản đang đăng nhập.
  router.post('/email-verification/send', authenticate(sessionService), otpSend, controller.sendEmailVerificationOtp);
  // POST /auth/email-verification: tên gọi khác của API gửi mã ở trên (cùng cách xử lý).
  router.post('/email-verification', authenticate(sessionService), otpSend, controller.sendEmailVerificationOtp);
  // POST /auth/email-verification/verify: nhập mã OTP để xác thực email.
  router.post('/email-verification/verify', authenticate(sessionService), otpVerify, controller.verifyEmailOtp);
  // POST /auth/verify-email: tên gọi khác của API nhập mã ở trên (cùng cách xử lý).
  router.post('/verify-email', authenticate(sessionService), otpVerify, controller.verifyEmailOtp);

  // Có Bearer thì xác thực Bearer; nếu không có thì controller dùng refresh cookie đã kiểm tra Origin.
  // POST /auth/logout: đăng xuất phiên hiện tại (thu hồi cả nhóm phiên của lần đăng nhập đó).
  router.post('/logout', checkAuthOrigin, authenticateIfBearer(sessionService), session.logout);
  // POST /auth/logout-all: đăng xuất khỏi mọi thiết bị; bắt buộc có access token hợp lệ.
  router.post('/logout-all', checkAuthOrigin, authenticate(sessionService), session.logoutAll);

  // (App mobile) Ứng dụng native không gửi cookie/Origin: refresh token đi trong body, không đặt cookie.
  // Phiên Redis, xoay vòng refresh token, phát hiện dùng lại token và giới hạn đăng nhập dùng chung với web.
  // Có Origin thì vẫn phải nằm trong CORS_ORIGIN (checkAuthOrigin).
  // POST /auth/mobile/login: app đăng nhập, nhận access_token + refresh_token ngay trong JSON trả về.
  router.post('/mobile/login', checkAuthOrigin, session.mobileLogin);
  // POST /auth/mobile/refresh: app gửi refresh_token trong body để đổi lấy cặp token mới.
  router.post('/mobile/refresh', checkAuthOrigin, session.mobileRefresh);
  // POST /auth/mobile/logout: app gửi refresh_token trong body để thu hồi phiên (kể cả khi access token đã hết hạn).
  router.post('/mobile/logout', checkAuthOrigin, session.mobileLogout);

  // Trả router để routes.js gắn vào đường dẫn /auth.
  return router;
}
