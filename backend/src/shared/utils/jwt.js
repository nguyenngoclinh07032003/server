import { createSecretKey } from 'node:crypto';
import jwt from 'jsonwebtoken';

// JWT chuẩn RFC 7519 qua thư viện jsonwebtoken, chỉ dùng HS256.

// jsonwebtoken 9 nhận khóa dạng chuỗi thì MỖI LẦN verify đều thử createPublicKey (ném lỗi vì đây là khóa đối
// xứng) rồi mới createSecretKey: ~0,2 ms CPU cho mỗi request có đăng nhập. Dựng KeyObject một lần cho mỗi khóa
// và dùng lại. Chỉ nhớ khóa gần nhất (thực tế chỉ có JWT_SECRET; test có thể truyền khóa khác).
let cachedKey = { secret: null, key: null };
function keyOf(secret) {
  if (typeof secret !== 'string' || secret.length === 0) return secret;
  if (cachedKey.secret !== secret) cachedKey = { secret, key: createSecretKey(Buffer.from(secret, 'utf8')) };
  return cachedKey.key;
}

// Ký JWT HS256. Payload tự đặt iat/exp (giây); client đọc được nên không đưa thông tin nhạy cảm vào.
// secret: khóa bí mật (lấy từ .env) dùng để ký; ai không có khóa thì không làm giả được token.
export function signJwt(payload, secret) {
  return jwt.sign(payload, keyOf(secret), { algorithm: 'HS256' });
}

// Trả payload khi đúng HS256 (chặn "none"/đổi thuật toán), chữ ký khớp, exp chưa qua, nbf (nếu có) đã tới
// và token bắt buộc có exp; ngược lại trả null.
// now: thời điểm hiện tại (mili giây), cho phép test truyền giờ giả.
export function verifyJwt(token, secret, now = Date.now()) {
  try {
    const claims = jwt.verify(token, keyOf(secret), { algorithms: ['HS256'], clockTimestamp: Math.floor(now / 1000) });
    return typeof claims?.exp === 'number' ? claims : null;
  } catch {
    return null;
  }
}
