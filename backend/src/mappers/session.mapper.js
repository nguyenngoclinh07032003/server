import { toLoginAccount } from './user.mapper.js';

// Kết quả nội bộ: controller chuyển refresh token sang cookie, không đưa vào JSON công khai.
export function toSessionResult(pair, user, remaining, accessSeconds) {
  return { access_token: pair.accessToken, expires_in: Math.min(accessSeconds, remaining),
    account: toLoginAccount(user), refreshToken: pair.refreshToken, refreshExpiresIn: remaining };
}
