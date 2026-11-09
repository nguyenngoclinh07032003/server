// Ngưỡng hành trình của thợ — cùng ngưỡng với appmobile/src/constants/techPolicy.js.
// App đã bỏ điểm uy tín và khóa nhận việc: ở đây chỉ còn phân loại mức trễ / trả việc để lưu vào đơn.
// % bồi thường tiền và voucher xin lỗi KHÔNG nằm ở đây: công thức tiền thuộc AIAS Mức 1 (AGENTS.md).
export const TECH_POLICY = Object.freeze({
  maxActiveJobs: 3,
  freeCancelMs: 15 * 60 * 1000, // trả việc trong 15 phút đầu sau khi nhận
  nearSlotMs: 2 * 60 * 60 * 1000, // còn < 2 giờ tới giờ hẹn
  lateGraceMin: 10,
  lateMidMin: 20,
  lateSevereMin: 45,
});

// Mẫu voucher (voucher.code_prefix) phát vào ví khách, giống techPolicy.js của app:
//   trễ 21–45 phút -> TRE20, trễ > 45 phút -> TRE50 (trễ nhẹ 11–20 phút chỉ cảnh báo, không phát);
//   thợ trả việc khi đã đi / đang làm -> XINLOI (30.000đ), trả việc sát giờ hẹn -> XINLOI20 (20.000đ).
// Chỉ chọn mẫu để phát mã; số tiền giảm khi dùng mã do công thức tiền của nhóm tính (AIAS Mức 1).
export const LATE_VOUCHER_PREFIX = Object.freeze({ mid: 'TRE20', severe: 'TRE50' });
export const RELEASE_VOUCHER_PREFIX = Object.freeze({ ONWAY: 'XINLOI', NEAR: 'XINLOI20' });

// Trễ so với đầu khung giờ hẹn. tier khớp service_request.late_tier.
export function assessLateness(scheduledStart, now = new Date()) {
  if (!scheduledStart) return { minutesLate: 0, tier: 'ok' };
  const minutesLate = Math.max(0, Math.floor((now - new Date(scheduledStart)) / 60000));
  if (minutesLate <= TECH_POLICY.lateGraceMin) return { minutesLate, tier: 'ok' };
  if (minutesLate <= TECH_POLICY.lateMidMin) return { minutesLate, tier: 'soft' };
  if (minutesLate <= TECH_POLICY.lateSevereMin) return { minutesLate, tier: 'mid' };
  return { minutesLate, tier: 'severe' };
}

// Phân loại lúc trả việc (assessCancelAfterAccept của app); nhãn được ghi vào technician_assignment.end_reason.
export function assessRelease({ assignedAt, scheduledStart, onTheWay }, now = new Date()) {
  if (onTheWay) return { severity: 'ONWAY', label: 'Trả việc khi đã di chuyển / đang xử lý' };
  const sinceAccept = now - new Date(assignedAt || now);
  const nearSlot = scheduledStart != null && new Date(scheduledStart) - now <= TECH_POLICY.nearSlotMs;
  if (nearSlot) return { severity: 'NEAR', label: 'Trả việc sát giờ hẹn' };
  if (sinceAccept > TECH_POLICY.freeCancelMs) return { severity: 'EARLY', label: 'Trả việc sau 15 phút kể từ khi nhận' };
  return { severity: 'FREE', label: 'Trả việc trong 15 phút đầu' };
}
