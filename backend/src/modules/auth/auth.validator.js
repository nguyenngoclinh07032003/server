import { z } from 'zod';
// Dùng chung các trường tài khoản; chuẩn hóa username/email nhưng giữ nguyên mật khẩu.
const accountFields = {
  username: z.string().trim().toLowerCase().min(1).max(100)
    .refine(value => !value.includes('@'), 'Username không được chứa @.'),
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(8).max(64),
  confirm_password: z.string().min(8).max(64),
  full_name: z.string().trim().min(1).max(200),
  address: z.string().trim().min(5).max(500).nullable().optional(),
  phone: z.string().trim().regex(/^\+?[0-9]{9,15}$/, 'Số điện thoại cần 9–15 chữ số, có thể bắt đầu bằng +.').nullable().optional(),
};
// Kiểm tra mật khẩu và xác nhận trùng nhau.
const passwordsMatch = value => value.password === value.confirm_password;
const mismatch = { path: ['confirm_password'], message: 'Xác nhận mật khẩu không khớp.' };
// Schema strict từ chối trường lạ; đăng ký công khai không nhận role/status và không tự sinh/ép buộc phone, address.
export const signupSchema = z.object({ ...accountFields }).strict().refine(passwordsMatch, mismatch);
// Tài khoản nội bộ nhận mọi role_code nội bộ (kể cả role tự tạo qua /roles); service kiểm tra role
// có tồn tại và is_internal trong transaction. CUSTOMER chỉ tạo qua đăng ký công khai.
export const internalAccountSchema = z.object({ ...accountFields,
  role: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Mã vai trò không hợp lệ.')
    .refine((code) => code !== 'CUSTOMER', 'Tài khoản nội bộ không dùng vai trò CUSTOMER.'),
}).strict().refine(passwordsMatch, mismatch);
// Chấp nhận username/email và mật khẩu; không chấp nhận tham số thừa.
export const loginSchema = z.object({
  identifier: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(8).max(64),
}).strict();

// Ảnh đại diện: chỉ URL http(s) hoặc mã lưu trữ (không có scheme, không bắt đầu bằng /),
// chặn javascript:/data: và URL dạng //host khi FE gắn vào href/src.
export const storageReferenceSchema = z.string().trim().max(255)
  .regex(/^(https?:\/\/[^\s"'<>\\]+|[A-Za-z0-9_][A-Za-z0-9._\-/]*)$/i,
    'Chỉ chấp nhận URL http(s) hoặc mã lưu trữ hợp lệ.');

// Cập nhật thông tin hồ sơ cá nhân.
export const updateProfileSchema = z
  .object({
    full_name: z.string().trim().min(1).max(200).optional(),
    phone: z.string().trim().min(1).max(30).nullable().optional(),
    ava_storage_reference: storageReferenceSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (data) => Object.keys(data).length > 0,
    "Phải cung cấp ít nhất một trường để cập nhật.",
  );

// (App) Khách tự xóa tài khoản: nhập lại mật khẩu để xác nhận.
export const deleteOwnAccountSchema = z
  .object({ password: z.string().min(1, 'Vui lòng nhập mật khẩu.').max(64) })
  .strict();

// Đổi mật khẩu tài khoản hiện tại.
export const changePasswordSchema = z
  .object({
    current_password: z.string().min(8).max(64),
    new_password: z.string().min(8).max(64),
    confirm_password: z.string().min(8).max(64),
  })
  .strict()
  .refine(
    (value) => value.new_password === value.confirm_password,
    {
      path: ["confirm_password"],
      message: "Xác nhận mật khẩu mới không khớp.",
    },
  )
  .refine(
    (value) => value.current_password !== value.new_password,
    {
      path: ["new_password"],
      message: "Mật khẩu mới không được trùng với mật khẩu hiện tại.",
    },
  );

// Quên mật khẩu: nhận username hoặc email.
export const forgotPasswordSchema = z.object({
  identifier: z.string().trim().toLowerCase().min(1).max(254),
}).strict();

// Đặt lại mật khẩu bằng mã OTP 6 chữ số đã gửi qua email.
export const resetPasswordSchema = z.object({
  identifier: z.string().trim().toLowerCase().min(1).max(254),
  otp: z.string().trim().regex(/^\d{6}$/, 'Mã OTP phải gồm đúng 6 chữ số.'),
  new_password: z.string().min(8).max(64),
  confirm_password: z.string().min(8).max(64),
}).strict().refine((value) => value.new_password === value.confirm_password, {
  path: ['confirm_password'],
  message: 'Xác nhận mật khẩu mới không khớp.',
});

// Xác thực mã OTP 6 chữ số gửi qua Email trước khi đặt lịch dịch vụ.
export const verifyEmailOtpSchema = z
  .object({
    otp: z.string().trim().regex(/^\d{6}$/, "Mã xác thực OTP phải gồm đúng 6 chữ số.").optional(),
    code: z.string().trim().regex(/^\d{6}$/, "Mã xác thực OTP phải gồm đúng 6 chữ số.").optional(),
  })
  .refine((data) => Boolean(data.otp || data.code), {
    message: "Vui lòng cung cấp mã xác thực OTP 6 chữ số.",
  });
