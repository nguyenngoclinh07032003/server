// randomBytes: sinh byte ngẫu nhiên (làm salt); scrypt: hàm băm mật khẩu chậm có chủ đích (khó dò mật khẩu);
// timingSafeEqual: so sánh hai chuỗi byte mất cùng thời gian dù sai ở đâu (chống đoán qua thời gian phản hồi).
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
// promisify: đổi hàm kiểu callback sang hàm trả Promise để dùng được với await.
import { promisify } from 'node:util';
// scrypt: phiên bản dùng await của hàm băm scrypt.
const scrypt = promisify(scryptCallback);
// options: tham số độ "nặng" của scrypt (N = chi phí CPU/bộ nhớ, r = kích thước khối, p = số luồng song song),
// maxmem 64 MB: giới hạn bộ nhớ cho phép. Càng nặng thì kẻ tấn công thử mật khẩu càng chậm.
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

// Băm mật khẩu bằng scrypt bất đồng bộ với salt ngẫu nhiên; lưu kèm phiên bản/tham số để kiểm tra lại.
// Băm = biến mật khẩu thành chuỗi không đảo ngược được; DB chỉ lưu chuỗi này, không lưu mật khẩu thật.
export async function hashPassword(password) {
  // salt: 16 byte ngẫu nhiên (dạng hex) để hai người cùng mật khẩu vẫn ra hai chuỗi băm khác nhau.
  const salt = randomBytes(16).toString('hex');
  // hash: kết quả băm dài 64 byte.
  const hash = await scrypt(password, salt, 64, options);
  // Chuỗi lưu DB: "scrypt$v1$N$r$p$salt$hash", ngăn cách bằng "$" để lúc đăng nhập tách ra kiểm tra.
  return `scrypt$v1$32768$8$3$${salt}$${hash.toString('hex')}`;
}
// Kiểm tra định dạng hash, băm lại bằng salt đã lưu và so sánh bằng timingSafeEqual.
// Phép so sánh tránh rò rỉ vị trí byte sai qua thời gian chạy; không trim hay đổi chữ hoa/thường mật khẩu.
export async function verifyPassword(password, storedHash) {
  // Một trong hai không phải chuỗi -> sai luôn.
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  // parts: tách chuỗi đã lưu theo "$" thành 7 phần.
  const parts = storedHash.split('$');
  // Sai định dạng (không đủ 7 phần, sai phiên bản/tham số, salt không phải 32 ký tự hex, hash không phải 128 ký tự hex) -> false.
  if (parts.length !== 7 || parts.slice(0, 5).join('$') !== 'scrypt$v1$32768$8$3'
    || !/^[a-f0-9]{32}$/.test(parts[5]) || !/^[a-f0-9]{128}$/.test(parts[6])) return false;
  // actual: băm lại mật khẩu vừa nhập bằng đúng salt đã lưu (parts[5]).
  const actual = await scrypt(password, parts[5], 64, options);
  // So với hash đã lưu (parts[6]); bằng nhau nghĩa là mật khẩu đúng.
  return timingSafeEqual(actual, Buffer.from(parts[6], 'hex'));
}
