// Kết quả nội bộ: controller chuyển refresh token sang cookie; JSON công khai gồm access_token, expires_in và account.
// pair: cặp token vừa tạo { accessToken, refreshToken }; user: dòng tài khoản đọc từ DB;
// remaining: số giây nhóm phiên còn sống; accessSeconds: tuổi thọ access token (900 giây = 15 phút).
export function toSessionResult(pair, user, remaining, accessSeconds) {
  // ID thông thường trả Number; BIGINT vượt giới hạn an toàn giữ chuỗi để không mất chính xác.
  const numericId = Number(user.user_id);
  const userId = Number.isSafeInteger(numericId) ? numericId : String(user.user_id);
  return {
    access_token: pair.accessToken,
    expires_in: Math.min(accessSeconds, remaining),
    account: {
      user_id: userId,
      username: user.username || '',
      email: user.email || '',
      role: { role_code: user.role_code || user.role?.role_code || user.role },
    },
    refreshToken: pair.refreshToken,
    refreshExpiresIn: remaining,
  };
}
