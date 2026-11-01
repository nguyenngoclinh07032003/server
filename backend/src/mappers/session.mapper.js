// Kết quả nội bộ: controller chuyển refresh token sang cookie, không đưa vào JSON công khai.
export function toSessionResult(pair, user, permissions, remaining, accessSeconds) {
  // ID thông thường trả Number; BIGINT vượt giới hạn an toàn giữ chuỗi để không mất chính xác.
  const numericId = Number(user.user_id);
  return { access_token: pair.accessToken, expires_in: Math.min(accessSeconds, remaining),
    user_id: Number.isSafeInteger(numericId) ? numericId : String(user.user_id),
    role: user.role_code, permissions,
    refreshToken: pair.refreshToken, refreshExpiresIn: remaining };
}
