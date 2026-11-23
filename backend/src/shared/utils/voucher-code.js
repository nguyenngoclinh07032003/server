// randomInt: sinh số nguyên ngẫu nhiên an toàn (khó đoán), dùng để chọn ký tự cho mã voucher.
import { randomInt } from 'node:crypto';

// Bỏ ký tự dễ nhầm (0/O, 1/I) để khách đọc mã dễ hơn. Khớp CHECK voucher_code ~ '^[A-Z0-9]+$'.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Sinh đuôi mã ngẫu nhiên gồm `length` ký tự (mặc định 6) lấy từ CODE_ALPHABET.
export function randomVoucherSuffix(length = 6) {
  // Tạo mảng `length` phần tử, mỗi phần tử là một ký tự ngẫu nhiên, rồi nối thành chuỗi.
  return Array.from({ length }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

// Sinh mã ví chưa tồn tại: prefix + 6 ký tự ngẫu nhiên, thử tối đa 5 lần. Trả null nếu không tạo được.
// codeExists: hàm do nơi gọi truyền vào (hỏi DB xem mã đã có trong ví voucher chưa).
export async function generateWalletCode(prefix, codeExists) {
  // Thử tối đa 5 lần.
  for (let i = 0; i < 5; i += 1) {
    // candidate: mã thử = tiền tố (code_prefix của mẫu voucher) + 6 ký tự ngẫu nhiên.
    const candidate = `${prefix}${randomVoucherSuffix()}`;
    // Mã chưa có trong DB -> dùng luôn.
    if (!await codeExists(candidate)) return candidate;
  }
  // 5 lần đều trùng -> trả null để nơi gọi tự xử lý.
  return null;
}
