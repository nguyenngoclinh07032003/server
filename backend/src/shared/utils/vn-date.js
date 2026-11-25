// Ngày theo giờ Việt Nam (+07:00, không có giờ mùa hè) dạng YYYY-MM-DD, dùng chung cho công nợ, bảo hành, biên bản.
// VN_OFFSET_MS: 7 giờ tính bằng mili giây (3_600_000 ms = 1 giờ; dấu "_" chỉ để dễ đọc số).
const VN_OFFSET_MS = 7 * 3_600_000;
// DAY_MS: số mili giây trong một ngày.
const DAY_MS = 86_400_000;

// vnParts: cộng 7 giờ vào thời điểm (giờ UTC) rồi đọc các thành phần theo UTC -> ngày giờ theo giờ VN.
// Mọi nơi cần ngày / giờ VN dùng hàm này (hoặc vnYmd), không tự cộng 7 giờ.
/** Ngày giờ VN của một thời điểm: ymd 'YYYY-MM-DD', hour 0-23, minute 0-59, day 1-31, month 1-12. */
export function vnParts(at = new Date()) {
  const vn = new Date(at.getTime() + VN_OFFSET_MS);
  return {
    ymd: vn.toISOString().slice(0, 10), hour: vn.getUTCHours(), minute: vn.getUTCMinutes(),
    day: vn.getUTCDate(), month: vn.getUTCMonth() + 1,
  };
}

/** Ngày VN (YYYY-MM-DD) của một thời điểm. */
export const vnYmd = (at = new Date()) => vnParts(at).ymd;

// ymdOf: null/chuỗi rỗng -> null; Date -> chuỗi ISO; còn lại -> chuỗi; rồi lấy 10 ký tự đầu (YYYY-MM-DD).
/** Giá trị cột DATE (chuỗi hoặc Date) -> YYYY-MM-DD; rỗng -> null. */
export const ymdOf = (value) => (value == null || value === ''
  ? null : (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10));

/** Cộng số ngày vào một ngày YYYY-MM-DD. */
// Vd. tính ngày hết hạn bảo hành = ngày hoàn thành + số ngày bảo hành.
export function addDaysYmd(ymd, days) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Số ngày từ fromYmd tới toYmd (âm nếu toYmd ở trước). */
export function diffDaysYmd(fromYmd, toYmd) {
  return Math.round((new Date(`${toYmd}T00:00:00Z`).getTime() - new Date(`${fromYmd}T00:00:00Z`).getTime()) / DAY_MS);
}
