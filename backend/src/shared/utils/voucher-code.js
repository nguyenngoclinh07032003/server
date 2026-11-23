import { randomInt } from 'node:crypto';

// Bỏ ký tự dễ nhầm (0/O, 1/I) để khách đọc mã dễ hơn. Khớp CHECK voucher_code ~ '^[A-Z0-9]+$'.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Chuỗi ngẫu nhiên (mặc định 6 ký tự) lấy từ bảng chữ trên, dùng randomInt của crypto.
export function randomVoucherSuffix(length = 6) {
  return Array.from({ length }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

// Sinh mã ví chưa tồn tại: prefix + 6 ký tự ngẫu nhiên, thử tối đa 5 lần. Trả null nếu không tạo được.
// codeExists: hàm do nơi gọi truyền vào (hỏi DB xem mã đã có trong ví voucher chưa).
export async function generateWalletCode(prefix, codeExists) {
  for (let i = 0; i < 5; i += 1) {
    const candidate = `${prefix}${randomVoucherSuffix()}`;
    if (!await codeExists(candidate)) return candidate;
  }
  return null;
}
