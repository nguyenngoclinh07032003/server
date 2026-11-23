// readFileSync: đọc file trên đĩa (đọc file hanoi-wards.json một lần khi khởi động).
import { readFileSync } from 'node:fs';
// zod: thư viện kiểm tra dữ liệu đầu vào (query tìm kiếm) theo khuôn mẫu.
import { z } from 'zod';
// AppError: lỗi có mã HTTP + mã lỗi rõ ràng để trả về app.
import { AppError } from '../../shared/utils/app-error.js';

/**
 * Khu vực phục vụ: chỉ Thành phố Hà Nội, theo đơn vị hành chính 2 cấp sau sáp nhập
 * (126 phường/xã, hiệu lực 01/07/2025). Không còn cấp quận/huyện.
 *
 * Dữ liệu: hanoi-wards.json, bản chụp từ provinces.open-api.vn/api/v2 (cập nhật bằng
 * `npm run sync:hanoi-wards`). Không gọi API ngoài khi đang phục vụ request.
 */
// DATA: toàn bộ nội dung file hanoi-wards.json (tỉnh, ngày hiệu lực, căn cứ pháp lý, danh sách phường/xã).
// new URL(..., import.meta.url): đường dẫn tính theo vị trí file này, chạy ở thư mục nào cũng đúng.
const DATA = JSON.parse(readFileSync(new URL('./hanoi-wards.json', import.meta.url), 'utf8'));

// Bỏ dấu + chữ thường để tìm "cau giay" ra "Phường Cầu Giấy".
// Các bước: tách chữ và dấu (NFD) -> xóa các dấu -> đổi đ/Đ thành d/D -> chữ thường -> gộp khoảng trắng -> cắt hai đầu.
export const fold = (s) => String(s ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/đ/g, 'd').replace(/Đ/g, 'D')
  .toLowerCase().replace(/\s+/g, ' ').trim();

// WARDS: danh sách phường/xã, mỗi phường kèm _key = tên đã bỏ dấu (tính sẵn một lần để tìm kiếm nhanh); freeze để không bị sửa.
const WARDS = DATA.wards.map((w) => Object.freeze({ ...w, _key: fold(w.name) }));
// BY_CODE: bảng tra nhanh phường theo mã (code -> phường).
const BY_CODE = new Map(WARDS.map((w) => [w.code, w]));
// PROVINCE_NAME: tên tỉnh/thành để ghép vào cuối địa chỉ.
const PROVINCE_NAME = DATA.province.name; // "Thành phố Hà Nội"

// publicWard: chỉ trả 3 trường cho app (mã, tên, loại phường/xã), bỏ _key nội bộ.
const publicWard = ({ code, name, division_type }) => ({ code, name, division_type });

// Khuôn query của GET /locations/hanoi/wards.
const listQuerySchema = z.object({
  // q: chữ tìm kiếm, tối đa 100 ký tự, không bắt buộc.
  q: z.string().trim().max(100, 'Search text must be at most 100 characters.').optional(),
  // type: lọc "phường" hoặc "xã", không bắt buộc.
  type: z.enum(['phường', 'xã']).optional(),
});

// Tìm phường/xã Hà Nội theo mã (đơn khách dùng để hiển thị tên phường); không có thì null.
export function findHanoiWard(code) {
  // ward: phường tìm được theo mã (đổi sang số vì mã trong file là số).
  const ward = BY_CODE.get(Number(code));
  // Có thì trả 3 trường công khai, không thì null.
  return ward ? publicWard(ward) : null;
}

// Địa chỉ cũ (chưa có ward_code) chỉ được nhận khi ghi rõ Hà Nội.
// Bỏ dấu rồi tìm chữ "ha noi" hoặc "hanoi" đứng riêng thành từ.
const mentionsHanoi = (text) => /\bha ?noi\b/.test(fold(text));

/**
 * Chuẩn hóa địa chỉ trước khi lưu sổ địa chỉ / đặt đơn.
 * - Có ward_code: phải là phường/xã của Hà Nội; address_text = "<số nhà, đường>, <Phường/Xã>, Thành phố Hà Nội"
 *   (không lặp lại nếu khách đã gõ sẵn tên phường hoặc "Hà Nội").
 * - Không có ward_code (app cũ): address_text phải có chữ "Hà Nội", nếu không -> ngoài khu vực phục vụ.
 * Trả về { address_text, ward_code }.
 */
export function normalizeServiceAddress({ address_text: text, ward_code: wardCode }) {
  // street: phần địa chỉ khách gõ (số nhà, đường...), bỏ khoảng trắng thừa; không có thì chuỗi rỗng.
  const street = String(text ?? '').trim();
  // Không có mã phường (app cũ): chỉ nhận khi địa chỉ ghi rõ Hà Nội.
  if (wardCode == null) {
    // Địa chỉ không nhắc tới Hà Nội -> ngoài khu vực phục vụ.
    if (!mentionsHanoi(street)) {
      // 400: báo hệ thống chỉ phục vụ Hà Nội, nhắc chọn phường/xã.
      throw new AppError(400, 'ADDRESS_OUTSIDE_SERVICE_AREA',
        'HRMSS currently serves Hà Nội only. Please choose a ward/commune of Hà Nội (ward_code).');
    }
    // Giữ nguyên địa chỉ, không có mã phường.
    return { address_text: street, ward_code: null };
  }
  // ward: phường/xã theo mã app gửi.
  const ward = BY_CODE.get(Number(wardCode));
  // Mã không thuộc Hà Nội -> 400.
  if (!ward) {
    // Báo mã phường không thuộc khu vực phục vụ.
    throw new AppError(400, 'WARD_NOT_IN_SERVICE_AREA', 'ward_code is not a ward/commune of Hà Nội.');
  }
  // folded: địa chỉ đã bỏ dấu để so sánh không phân biệt dấu / hoa thường.
  const folded = fold(street);
  // parts: các phần sẽ ghép thành địa chỉ đầy đủ, bắt đầu bằng phần khách gõ.
  const parts = [street];
  // Khách chưa gõ tên phường thì thêm tên phường vào (tránh lặp nếu đã gõ).
  if (!folded.includes(ward._key)) parts.push(ward.name);
  // Khách chưa gõ "Hà Nội" thì thêm "Thành phố Hà Nội" vào cuối.
  if (!mentionsHanoi(street)) parts.push(PROVINCE_NAME);
  // Bỏ phần rỗng, nối bằng dấu phẩy; trả kèm mã phường chuẩn.
  return { address_text: parts.filter(Boolean).join(', '), ward_code: ward.code };
}

// Tạo service danh mục địa giới (routes gọi listHanoiWards).
export function createLocationsService() {
  // Trả về các hàm nghiệp vụ.
  return {
    // Danh sách phường/xã Hà Nội theo bộ lọc trong query.
    listHanoiWards(query = {}) {
      // parsed: kết quả kiểm tra query (không ném lỗi ngay, tự xử lý bên dưới).
      const parsed = listQuerySchema.safeParse(query);
      // Query sai khuôn -> 400 kèm thông điệp lỗi đầu tiên.
      if (!parsed.success) {
        // Báo lỗi dữ liệu.
        throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid query.');
      }
      // q: chữ tìm kiếm; type: phường hoặc xã.
      const { q, type } = parsed.data;
      // key: chữ tìm đã bỏ dấu (q rỗng thì key rỗng = không lọc theo tên).
      const key = fold(q);
      // items: phường/xã khớp loại (nếu có) và tên chứa chữ tìm (nếu có), chỉ giữ trường công khai.
      const items = WARDS
        .filter((w) => (!type || w.division_type === type) && (!key || w._key.includes(key)))
        .map(publicWard);
      // Trả dữ liệu cho app.
      return {
        // Thông tin tỉnh/thành (mã, tên).
        province: DATA.province,
        // Ngày danh mục bắt đầu có hiệu lực.
        effective_from: DATA.effective_from,
        // Căn cứ pháp lý của danh mục.
        legal_basis: DATA.legal_basis,
        // Số phường/xã tìm được.
        total: items.length,
        // Danh sách phường/xã.
        items,
      };
    },
  };
}
