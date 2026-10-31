import { signupSchema, updateProfileSchema, changePasswordSchema } from "../validators/auth.validator.js";
import { hashPassword, verifyPassword } from "../utils/password.js";
import { AppError } from "../utils/app-error.js";
import { withTransaction } from "../repositories/transaction.js";
import { createUserRepository } from "../repositories/user.repository.js";
import { toPublicAccount, toPublicProfile } from "../mappers/user.mapper.js";

// Điều phối nghiệp vụ xác thực và thông tin cá nhân.
export function createAuthService({
  transaction = withTransaction,
  repository = createUserRepository,
} = {}) {
  return {
    // Kiểm tra dữ liệu, băm mật khẩu rồi tạo account/profile trong cùng transaction.
    async signup(input) {
      const parsed = signupSchema.safeParse(input);
      if (!parsed.success)
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Dữ liệu không hợp lệ.",
          parsed.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          })),
        );
      const { username, email, password, full_name, phone } = parsed.data;
      const passwordHash = await hashPassword(password);
      try {
        return await transaction(async (client) => {
          const users = repository(client);
          // Tự gán CUSTOMER; không nhận role/trạng thái từ yêu cầu đăng ký công khai.
          const userId = await users.insertAccount({
            username,
            email,
            passwordHash,
            roleCode: "CUSTOMER",
          });
          if (!userId)
            throw new AppError(
              503,
              "ROLE_NOT_CONFIGURED",
              "Vai trò khách hàng chưa được cấu hình.",
            );
          await users.insertProfile({
            userId,
            full_name,
            phone: phone ?? null,
          });
          return {
            account: toPublicAccount(await users.findAccountById(userId)),
            profile: toPublicProfile(await users.findProfileByUserId(userId)),
          };
        });
      } catch (error) {
        if (error.code === "23505")
          throw new AppError(
            409,
            "ACCOUNT_ALREADY_EXISTS",
            "Username hoặc email đã được sử dụng.",
          );
        throw error;
      }
    },

    // Cập nhật thông tin hồ sơ của chính người dùng đang đăng nhập.
    async updateProfile(userId, input) {
      const parsed = updateProfileSchema.safeParse(input);
      if (!parsed.success)
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Dữ liệu không hợp lệ.",
          parsed.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          })),
        );
      const users = repository();
      const updated = await users.updateProfile(userId, parsed.data);
      if (!updated)
        throw new AppError(404, "PROFILE_NOT_FOUND", "Không tìm thấy hồ sơ.");
      return toPublicProfile(updated);
    },

    // Đổi mật khẩu tài khoản hiện tại và thu hồi các phiên đăng nhập khác.
    async changePassword(userId, input, sessionService) {
      const parsed = changePasswordSchema.safeParse(input);
      if (!parsed.success)
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Dữ liệu không hợp lệ.",
          parsed.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          })),
        );
      const users = repository();
      const account = await users.findAccountById(userId);
      if (!account || account.account_status !== "ACTIVE")
        throw new AppError(401, "UNAUTHENTICATED", "Tài khoản không khả dụng.");

      const credentials = await users.findCredentialsByIdentifier(account.username);
      if (!credentials?.password_hash)
        throw new AppError(401, "UNAUTHENTICATED", "Mật khẩu hiện tại không đúng.");

      const isMatch = await verifyPassword(parsed.data.current_password, credentials.password_hash);
      if (!isMatch)
        throw new AppError(400, "INVALID_CURRENT_PASSWORD", "Mật khẩu hiện tại không chính xác.");

      const newPasswordHash = await hashPassword(parsed.data.new_password);
      await users.updatePassword(userId, newPasswordHash);

      // Thu hồi tất cả phiên cũ trên Redis để buộc đăng nhập lại bằng mật khẩu mới
      if (typeof sessionService?.logoutAll === "function") {
        await sessionService.logoutAll(userId);
      }
      return { success: true };
    },
  };
}
