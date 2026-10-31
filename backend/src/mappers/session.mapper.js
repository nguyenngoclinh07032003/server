// Kết quả nội bộ: controller chuyển refresh token sang cookie, không đưa vào JSON công khai.
export function toSessionResult(pair, user, remaining, accessSeconds) {
  const roleCode = user?.role?.role_code || user?.role_code || user?.role;
  return {
    access_token: pair.accessToken,
    expires_in: Math.min(accessSeconds, remaining),
    user_id: user.user_id,
    role: roleCode,
    refreshToken: pair.refreshToken,
    refreshExpiresIn: remaining,
  };
}
