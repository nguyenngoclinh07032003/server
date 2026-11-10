import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { AppError } from '../../shared/utils/app-error.js';

/**
 * Khu vực phục vụ: chỉ Thành phố Hà Nội, theo đơn vị hành chính 2 cấp sau sáp nhập
 * (126 phường/xã, hiệu lực 01/07/2025). Không còn cấp quận/huyện.
 *
 * Dữ liệu: hanoi-wards.json, bản chụp từ provinces.open-api.vn/api/v2 (cập nhật bằng
 * `npm run sync:hanoi-wards`). Không gọi API ngoài khi đang phục vụ request.
 */
const DATA = JSON.parse(readFileSync(new URL('./hanoi-wards.json', import.meta.url), 'utf8'));

// Bỏ dấu + chữ thường để tìm "cau giay" ra "Phường Cầu Giấy".
export const fold = (s) => String(s ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/đ/g, 'd').replace(/Đ/g, 'D')
  .toLowerCase().replace(/\s+/g, ' ').trim();

const WARDS = DATA.wards.map((w) => Object.freeze({ ...w, _key: fold(w.name) }));
const BY_CODE = new Map(WARDS.map((w) => [w.code, w]));
const PROVINCE_NAME = DATA.province.name; // "Thành phố Hà Nội"

const publicWard = ({ code, name, division_type }) => ({ code, name, division_type });

const listQuerySchema = z.object({
  q: z.string().trim().max(100, 'Search text must be at most 100 characters.').optional(),
  type: z.enum(['phường', 'xã']).optional(),
});

export function findHanoiWard(code) {
  const ward = BY_CODE.get(Number(code));
  return ward ? publicWard(ward) : null;
}

// Địa chỉ cũ (chưa có ward_code) chỉ được nhận khi ghi rõ Hà Nội.
const mentionsHanoi = (text) => /\bha ?noi\b/.test(fold(text));

/**
 * Chuẩn hóa địa chỉ trước khi lưu sổ địa chỉ / đặt đơn.
 * - Có ward_code: phải là phường/xã của Hà Nội; address_text = "<số nhà, đường>, <Phường/Xã>, Thành phố Hà Nội"
 *   (không lặp lại nếu khách đã gõ sẵn tên phường hoặc "Hà Nội").
 * - Không có ward_code (app cũ): address_text phải có chữ "Hà Nội", nếu không -> ngoài khu vực phục vụ.
 * Trả về { address_text, ward_code }.
 */
export function normalizeServiceAddress({ address_text: text, ward_code: wardCode }) {
  const street = String(text ?? '').trim();
  if (wardCode == null) {
    if (!mentionsHanoi(street)) {
      throw new AppError(400, 'ADDRESS_OUTSIDE_SERVICE_AREA',
        'HRMSS currently serves Hà Nội only. Please choose a ward/commune of Hà Nội (ward_code).');
    }
    return { address_text: street, ward_code: null };
  }
  const ward = BY_CODE.get(Number(wardCode));
  if (!ward) {
    throw new AppError(400, 'WARD_NOT_IN_SERVICE_AREA', 'ward_code is not a ward/commune of Hà Nội.');
  }
  const folded = fold(street);
  const parts = [street];
  if (!folded.includes(ward._key)) parts.push(ward.name);
  if (!mentionsHanoi(street)) parts.push(PROVINCE_NAME);
  return { address_text: parts.filter(Boolean).join(', '), ward_code: ward.code };
}

export function createLocationsService() {
  return {
    listHanoiWards(query = {}) {
      const parsed = listQuerySchema.safeParse(query);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid query.');
      }
      const { q, type } = parsed.data;
      const key = fold(q);
      const items = WARDS
        .filter((w) => (!type || w.division_type === type) && (!key || w._key.includes(key)))
        .map(publicWard);
      return {
        province: DATA.province,
        effective_from: DATA.effective_from,
        legal_basis: DATA.legal_basis,
        total: items.length,
        items,
      };
    },
  };
}
