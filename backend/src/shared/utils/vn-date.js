// Ngày theo giờ Việt Nam (+07:00, không có giờ mùa hè) dạng YYYY-MM-DD, dùng chung cho công nợ, bảo hành, biên bản.
const VN_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

/** Ngày VN (YYYY-MM-DD) của một thời điểm. */
export const vnYmd = (at = new Date()) => new Date(at.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);

/** Giá trị cột DATE (chuỗi hoặc Date) -> YYYY-MM-DD; rỗng -> null. */
export const ymdOf = (value) => (value == null || value === ''
  ? null : (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10));

/** Cộng số ngày vào một ngày YYYY-MM-DD. */
export function addDaysYmd(ymd, days) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Số ngày từ fromYmd tới toYmd (âm nếu toYmd ở trước). */
export function diffDaysYmd(fromYmd, toYmd) {
  return Math.round((new Date(`${toYmd}T00:00:00Z`).getTime() - new Date(`${fromYmd}T00:00:00Z`).getTime()) / DAY_MS);
}
