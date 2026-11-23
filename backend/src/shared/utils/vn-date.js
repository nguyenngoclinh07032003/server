// Ngày theo giờ Việt Nam (+07:00, không có giờ mùa hè) dạng YYYY-MM-DD, dùng chung cho công nợ, bảo hành, biên bản.
// VN_OFFSET_MS: 7 giờ tính bằng mili giây (3_600_000 ms = 1 giờ; dấu "_" chỉ để dễ đọc số).
const VN_OFFSET_MS = 7 * 3_600_000;
// DAY_MS: số mili giây trong một ngày.
const DAY_MS = 86_400_000;

// vnYmd: cộng 7 giờ vào thời điểm (giờ UTC) rồi lấy 10 ký tự đầu của chuỗi ISO -> ngày theo giờ VN.
/** Ngày VN (YYYY-MM-DD) của một thời điểm. */
export const vnYmd = (at = new Date()) => new Date(at.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);

// ymdOf: null/chuỗi rỗng -> null; Date -> chuỗi ISO; còn lại -> chuỗi; rồi lấy 10 ký tự đầu (YYYY-MM-DD).
/** Giá trị cột DATE (chuỗi hoặc Date) -> YYYY-MM-DD; rỗng -> null. */
export const ymdOf = (value) => (value == null || value === ''
  ? null : (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10));

/** Cộng số ngày vào một ngày YYYY-MM-DD. */
// Vd. tính ngày hết hạn bảo hành = ngày hoàn thành + số ngày bảo hành.
export function addDaysYmd(ymd, days) {
  // d: mốc 00:00 giờ UTC của ngày đó (dùng UTC để không bị lệch múi giờ của máy chủ).
  const d = new Date(`${ymd}T00:00:00Z`);
  // Cộng thêm `days` ngày (số âm thì lùi lại).
  d.setUTCDate(d.getUTCDate() + days);
  // Trả lại dạng YYYY-MM-DD.
  return d.toISOString().slice(0, 10);
}

/** Số ngày từ fromYmd tới toYmd (âm nếu toYmd ở trước). */
export function diffDaysYmd(fromYmd, toYmd) {
  // Lấy hiệu hai mốc 00:00 UTC (mili giây) chia cho số mili giây một ngày, làm tròn ra số nguyên.
  return Math.round((new Date(`${toYmd}T00:00:00Z`).getTime() - new Date(`${fromYmd}T00:00:00Z`).getTime()) / DAY_MS);
}
