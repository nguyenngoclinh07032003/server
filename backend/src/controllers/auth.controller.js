import { asyncHandler } from '../utils/async-handler.js';
import { success } from '../utils/response.js';


// Chuyển dữ liệu đăng ký sang service để kiểm tra đầu vào và tạo tài khoản.
export function createAuthController(service) {
  return {
    signup: asyncHandler(async (req, res) => success(res, {
      status: 201, code: 'ACCOUNT_CREATED', message: 'Đăng ký thành công.',
      data: await service.signup(req.body),
    })),
  };
}
