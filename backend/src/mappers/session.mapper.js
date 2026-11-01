// Kết quả nội bộ: controller chuyển refresh token sang cookie, không đưa vào JSON công khai.
export function toSessionResult(pair, user, permissions, remaining, accessSeconds) {
  // ID thông thường trả Number; BIGINT vượt giới hạn an toàn giữ chuỗi để không mất chính xác.
  const numericId = Number(user.user_id);
  const userId = Number.isSafeInteger(numericId) ? numericId : String(user.user_id);
  const roleCode = user.role_code || user.role?.role_code || user.role;
  return {
    access_token: pair.accessToken,
    expires_in: Math.min(accessSeconds, remaining),
    user_id: userId,
    role: roleCode,
    permissions,
    account: {
      user_id: userId,
      username: user.username || '',
      email: user.email || '',
      role: { role_code: roleCode },
    },
    refreshToken: pair.refreshToken,
    refreshExpiresIn: remaining,
  };
}
