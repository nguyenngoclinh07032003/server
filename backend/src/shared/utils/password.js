import { scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import argon2 from 'argon2';

// Mật khẩu mới băm bằng Argon2id ở mức tối thiểu OWASP (Password Storage Cheat Sheet): 19 MiB bộ nhớ, 2 vòng, 1 luồng.
// Kiểm một lần ~30 ms (scrypt cũ ~1 s trên VPS) mà vẫn đạt chuẩn chống dò mật khẩu khi lộ DB.
// Hash tự mô tả tham số: $argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash> (~97 ký tự, vừa cột VARCHAR(255)).
const ARGON2_OPTIONS = Object.freeze({ type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });

// Hash cũ (trước 25/11/2026): scrypt N=32768, r=8, p=3 — vẫn kiểm được; đăng nhập đúng thì service băm lại bằng Argon2id.
const scrypt = promisify(scryptCallback);
const LEGACY_PREFIX = 'scrypt$v1$32768$8$3';
const LEGACY_OPTIONS = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

const isArgon2 = (hash) => hash.startsWith('$argon2id$');

// Băm mật khẩu mới bằng Argon2id (salt ngẫu nhiên do thư viện sinh). Không trim hay đổi chữ hoa/thường.
export async function hashPassword(password) {
  return argon2.hash(password, ARGON2_OPTIONS);
}

// Kiểm mật khẩu với hash đã lưu (Argon2id hoặc scrypt cũ). Hash hỏng / không nhận dạng được (vd. '!' của tài khoản system) -> false.
export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  if (isArgon2(storedHash)) {
    try {
      return await argon2.verify(storedHash, password);
    } catch {
      return false;
    }
  }
  return verifyLegacyScrypt(password, storedHash);
}

// Hash cần băm lại theo cấu hình hiện tại không: scrypt cũ, hoặc Argon2id khác tham số. Chuỗi không phải hash -> false.
export function needsRehash(storedHash) {
  if (typeof storedHash !== 'string') return false;
  if (storedHash.startsWith(`${LEGACY_PREFIX}$`)) return true;
  if (!isArgon2(storedHash)) return false;
  try {
    return argon2.needsRehash(storedHash, ARGON2_OPTIONS);
  } catch {
    return false;
  }
}

// scrypt cũ: kiểm định dạng, băm lại bằng salt đã lưu, so sánh bằng timingSafeEqual (không rò vị trí byte sai qua thời gian).
async function verifyLegacyScrypt(password, storedHash) {
  const parts = storedHash.split('$');
  if (parts.length !== 7 || parts.slice(0, 5).join('$') !== LEGACY_PREFIX
    || !/^[a-f0-9]{32}$/.test(parts[5]) || !/^[a-f0-9]{128}$/.test(parts[6])) return false;
  const actual = await scrypt(password, parts[5], 64, LEGACY_OPTIONS);
  return timingSafeEqual(actual, Buffer.from(parts[6], 'hex'));
}
