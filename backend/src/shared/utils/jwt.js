// jsonwebtoken: thư viện tạo và kiểm tra JWT (chuỗi token có chữ ký mà app gửi kèm mỗi request).
import jwt from 'jsonwebtoken';

// JWT chuẩn RFC 7519 qua thư viện jsonwebtoken, chỉ dùng HS256.

// Ký JWT HS256. Payload tự đặt iat/exp (giây); client đọc được nên không đưa thông tin nhạy cảm vào.
// secret: khóa bí mật (lấy từ .env) dùng để ký; ai không có khóa thì không làm giả được token.
export function signJwt(payload, secret) {
  // Tạo token đã ký bằng thuật toán HS256.
  return jwt.sign(payload, secret, { algorithm: 'HS256' });
}

// Trả payload khi đúng HS256 (chặn "none"/đổi thuật toán), chữ ký khớp, exp chưa qua, nbf (nếu có) đã tới
// và token bắt buộc có exp; ngược lại trả null.
// now: thời điểm hiện tại (mili giây), cho phép test truyền giờ giả.
export function verifyJwt(token, secret, now = Date.now()) {
  // jwt.verify ném lỗi khi token sai/hết hạn -> bắt ở catch.
  try {
    // claims: nội dung token sau khi kiểm tra; clockTimestamp đổi now sang giây để so với exp.
    const claims = jwt.verify(token, secret, { algorithms: ['HS256'], clockTimestamp: Math.floor(now / 1000) });
    // Token không có hạn dùng (exp) thì không chấp nhận -> null.
    return typeof claims?.exp === 'number' ? claims : null;
  } catch {
    // Mọi lỗi (chữ ký sai, hết hạn, sai định dạng) -> null, nơi gọi trả 401.
    return null;
  }
}
