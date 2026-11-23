import { Router } from 'express';
import { createAuthController } from './auth.controller.js';
import { createSessionController } from './session.controller.js';
import { authenticate, authenticateIfBearer } from '../../shared/middlewares/authenticate.js';
import { checkAuthOrigin } from './refresh-cookie.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { limitUserAction } from '../../shared/middlewares/rate-limit.js';

// Khai báo tuyến xác thực, kiểm tra Origin và phiên trước khi gọi controller.
// service: nghiệp vụ tài khoản (auth.service); sessionService: nghiệp vụ phiên/token (session.service).
export function createAuthRoutes(service, sessionService) {
  const router = Router();
  const controller = createAuthController(service, sessionService);
  const session = createSessionController(sessionService);

  // Giới hạn tần suất theo IP trước khi service băm mật khẩu.
  const limitSignup = asyncHandler(async (req, _res, next) => {
    await sessionService.allowSignup(req.ip);
    next();
  });

  // Validation dữ liệu đầu vào được xử lý tại service, không đặt tại route.
  // /register là tên gọi khác của /signup (cùng handler).
  router.post('/signup', limitSignup, controller.signup);
  router.post('/register', limitSignup, controller.signup);
  // Đăng nhập/refresh trên web: refresh token nằm trong cookie HttpOnly.
  router.post('/login', checkAuthOrigin, session.login);
  router.post('/refresh', checkAuthOrigin, session.refresh);
  // Hồ sơ, đổi mật khẩu của người đang đăng nhập.
  router.get('/profile', authenticate(sessionService), session.profile);
  router.get('/me', authenticate(sessionService), session.me);
  router.patch('/me/profile', authenticate(sessionService), controller.updateProfile);
  router.post('/change-password', authenticate(sessionService), limitUserAction(sessionService, 'change-password'), controller.changePassword);
  // (App) Khách tự xóa tài khoản (xóa mềm), cần nhập lại mật khẩu.
  router.delete('/me', authenticate(sessionService), limitUserAction(sessionService, 'delete-account'), controller.deleteOwnAccount);
  // Quên mật khẩu (không cần đăng nhập): gửi mã OTP qua email rồi đặt mật khẩu mới bằng mã đó.
  router.post('/forgot-password', checkAuthOrigin, session.forgotPassword);
  router.post('/reset-password', checkAuthOrigin, session.resetPassword);

  // Xác thực địa chỉ Email bằng mã OTP 6 chữ số trước khi cho phép đặt lịch dịch vụ.
  // /email-verification và /verify-email là tên gọi khác của /send và /verify.
  router.get('/email-verification/status', authenticate(sessionService), controller.emailVerificationStatus);
  const otpSend = limitUserAction(sessionService, 'email-otp-send');
  const otpVerify = limitUserAction(sessionService, 'email-otp-verify');
  router.post('/email-verification/send', authenticate(sessionService), otpSend, controller.sendEmailVerificationOtp);
  router.post('/email-verification', authenticate(sessionService), otpSend, controller.sendEmailVerificationOtp);
  router.post('/email-verification/verify', authenticate(sessionService), otpVerify, controller.verifyEmailOtp);
  router.post('/verify-email', authenticate(sessionService), otpVerify, controller.verifyEmailOtp);

  // Có Bearer thì xác thực Bearer; nếu không có thì controller dùng refresh cookie đã kiểm tra Origin.
  router.post('/logout', checkAuthOrigin, authenticateIfBearer(sessionService), session.logout);
  router.post('/logout-all', checkAuthOrigin, authenticate(sessionService), session.logoutAll);

  // (App mobile) Ứng dụng native không gửi cookie/Origin: refresh token đi trong body, không đặt cookie.
  // Phiên Redis, xoay vòng refresh token, phát hiện dùng lại token và giới hạn đăng nhập dùng chung với web.
  // Có Origin thì vẫn phải nằm trong CORS_ORIGIN (checkAuthOrigin).
  router.post('/mobile/login', checkAuthOrigin, session.mobileLogin);
  router.post('/mobile/refresh', checkAuthOrigin, session.mobileRefresh);
  router.post('/mobile/logout', checkAuthOrigin, session.mobileLogout);

  return router;
}
