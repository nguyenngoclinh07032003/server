import { z } from 'zod';
// Dùng chung các trường tài khoản; chuẩn hóa username/email nhưng giữ nguyên mật khẩu.
const accountFields = {
  username: z.string().trim().toLowerCase().min(1).max(100)
    .refine(value => !value.includes('@'), 'Username must not contain @.'),
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(8).max(64),
  confirm_password: z.string().min(8).max(64),
  full_name: z.string().trim().min(1).max(200),
  address: z.string().trim().min(5).max(500).nullable().optional(),
  phone: z.string().trim().regex(/^\+?[0-9]{9,15}$/, 'Phone number must have 9-15 digits and may start with +.').nullable().optional(),
};
// Kiểm tra mật khẩu và xác nhận trùng nhau.
const passwordsMatch = value => value.password === value.confirm_password;
const mismatch = { path: ['confirm_password'], message: 'Password confirmation does not match.' };
// Schema strict từ chối trường lạ; đăng ký công khai không nhận role/status và không tự sinh/ép buộc phone, address.
export const signupSchema = z.object({ ...accountFields }).strict().refine(passwordsMatch, mismatch);
// Tài khoản nội bộ nhận mọi role_code nội bộ (kể cả role tự tạo qua /roles); service kiểm tra role
// có tồn tại và is_internal trong transaction. CUSTOMER chỉ tạo qua đăng ký công khai.
export const internalAccountSchema = z.object({ ...accountFields,
  role: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Invalid role code.')
    .refine((code) => code !== 'CUSTOMER', 'Internal accounts cannot use the CUSTOMER role.'),
}).strict().refine(passwordsMatch, mismatch);
// Nhân viên tạo tài khoản KHÁCH HÀNG hộ khách: như đăng ký công khai nhưng bắt buộc SĐT (hồ sơ khách cần SĐT,
// dùng để nối với khách đã gọi tổng đài). Không nhận role/status.
export const customerAccountSchema = z.object({ ...accountFields,
  phone: accountFields.phone.unwrap().unwrap(),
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
    'Only http(s) URLs or valid storage keys are accepted.');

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
    "At least one field must be provided to update.",
  );

// (App) Khách tự xóa tài khoản: nhập lại mật khẩu để xác nhận.
export const deleteOwnAccountSchema = z
  .object({ password: z.string().min(1, 'Please enter your password.').max(64) })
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
      message: "New password confirmation does not match.",
    },
  )
  .refine(
    (value) => value.current_password !== value.new_password,
    {
      path: ["new_password"],
      message: "The new password must be different from the current password.",
    },
  );

// Quên mật khẩu: nhận username hoặc email.
export const forgotPasswordSchema = z.object({
  identifier: z.string().trim().toLowerCase().min(1).max(254),
}).strict();

// Đặt lại mật khẩu bằng mã OTP 6 chữ số đã gửi qua email.
export const resetPasswordSchema = z.object({
  identifier: z.string().trim().toLowerCase().min(1).max(254),
  otp: z.string().trim().regex(/^\d{6}$/, 'The OTP code must be exactly 6 digits.'),
  new_password: z.string().min(8).max(64),
  confirm_password: z.string().min(8).max(64),
}).strict().refine((value) => value.new_password === value.confirm_password, {
  path: ['confirm_password'],
  message: 'New password confirmation does not match.',
});

// Xác thực mã OTP 6 chữ số gửi qua Email trước khi đặt lịch dịch vụ.
export const verifyEmailOtpSchema = z
  .object({
    otp: z.string().trim().regex(/^\d{6}$/, "The OTP code must be exactly 6 digits.").optional(),
    code: z.string().trim().regex(/^\d{6}$/, "The OTP code must be exactly 6 digits.").optional(),
  })
  .refine((data) => Boolean(data.otp || data.code), {
    message: "Please provide the 6-digit OTP code.",
  });
