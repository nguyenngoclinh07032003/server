import { toLoginAccount } from './user.mapper.js';

// Kết quả nội bộ: controller chuyển refresh token sang cookie, không đưa vào JSON công khai.
export function toSessionResult(pair, user, remaining, accessSeconds) {
  const account = toLoginAccount(user);
  const roleCode = account?.role?.role_code || account?.role;
  return {
    access_token: pair.accessToken,
    accessToken: pair.accessToken,
    token_type: 'Bearer',
    expires_in: Math.min(accessSeconds, remaining),
    account,
    role: roleCode,
    role_code: roleCode,
    user_id: account?.user_id,
    refreshToken: pair.refreshToken,
    refreshExpiresIn: remaining,
  };
}
