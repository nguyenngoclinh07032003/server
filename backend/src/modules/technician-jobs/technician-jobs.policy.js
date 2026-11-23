// Ngưỡng hành trình của thợ — cùng ngưỡng với appmobile/src/constants/techPolicy.js.
// App đã bỏ điểm uy tín và khóa nhận việc: ở đây chỉ còn phân loại mức trễ / trả việc để lưu vào đơn.
// % bồi thường tiền và voucher xin lỗi KHÔNG nằm ở đây: công thức tiền thuộc AIAS Mức 1 (AGENTS.md).
// Object.freeze: khóa đối tượng để không ai sửa được ngưỡng lúc chạy; export để service, dispatch, app-config dùng chung.
export const TECH_POLICY = Object.freeze({
  maxActiveJobs: 3,
  freeCancelMs: 15 * 60 * 1000, // trả việc trong 15 phút đầu sau khi nhận
  nearSlotMs: 2 * 60 * 60 * 1000, // còn < 2 giờ tới giờ hẹn
  lateGraceMin: 10,
  lateMidMin: 20,
  lateSevereMin: 45,
  // Sai số GPS (location_accuracy) được trừ khi kiểm tra bán kính check-in, tối đa 100 m
  // để không lách được bằng cách gửi accuracy thật lớn.
  checkInAccuracyCapM: 100,
});

// Mẫu voucher (voucher.code_prefix) phát vào ví khách, giống techPolicy.js của app:
//   trễ 21–45 phút -> TRE20, trễ > 45 phút -> TRE50 (trễ nhẹ 11–20 phút chỉ cảnh báo, không phát);
//   thợ trả việc khi đã đi / đang làm -> XINLOI (30.000đ), trả việc sát giờ hẹn -> XINLOI20 (20.000đ).
// Chỉ chọn mẫu để phát mã; số tiền giảm khi dùng mã do công thức tiền của nhóm tính (AIAS Mức 1).
// Mức trễ -> mẫu voucher bồi thường: 'mid' phát TRE20, 'severe' phát TRE50 (mức 'ok' / 'soft' không có mẫu nên không phát).
export const LATE_VOUCHER_PREFIX = Object.freeze({ mid: 'TRE20', severe: 'TRE50' });
// Mức trả việc -> mẫu voucher xin lỗi: ONWAY phát XINLOI, NEAR phát XINLOI20 (EARLY / FREE không phát).
export const RELEASE_VOUCHER_PREFIX = Object.freeze({ ONWAY: 'XINLOI', NEAR: 'XINLOI20' });

// Mức trễ khi check-in, theo appmobile/src/constants/techPolicy.js (assessLateness, bản 1b7ae52):
//   * thợ mới nhận ca trong vòng 45 phút -> coi như đang đến, không trễ;
//   * check-in trước/trong khung giờ hẹn -> đúng giờ; trễ tính từ CUỐI khung (không có cuối khung: đầu khung + 60 phút);
//   * nhận ca sát/sau giờ hẹn (ca điều phối gấp): tính từ lúc nhận + 30 phút di chuyển nếu mốc đó muộn hơn;
//   * số phút trễ tối đa 60. tier khớp service_request.late_tier.
// MIN = 1 phút tính bằng mili-giây, dùng để đổi khoảng thời gian (ms) ra phút.
const MIN = 60 * 1000;
// Trả { minutesLate, tier } với tier: ok | soft | mid | severe.
export function assessLateness({ scheduledStart, scheduledEnd = null, acceptedAt = null }, now = new Date()) {
  if (!scheduledStart) return { minutesLate: 0, tier: 'ok' };
  const start = new Date(scheduledStart).getTime();
  const accepted = acceptedAt ? new Date(acceptedAt).getTime() : null;
  if (accepted != null && now - accepted <= 45 * MIN) return { minutesLate: 0, tier: 'ok' };
  const deadline = scheduledEnd ? new Date(scheduledEnd).getTime() : start + 60 * MIN;
  if (now <= deadline) return { minutesLate: 0, tier: 'ok' };
  let minutesLate = Math.max(0, Math.floor((now - deadline) / MIN));
  if (accepted != null && accepted + 30 * MIN > deadline) {
    minutesLate = Math.max(0, Math.floor((now - (accepted + 30 * MIN)) / MIN));
  }
  minutesLate = Math.min(minutesLate, 60);
  if (minutesLate <= TECH_POLICY.lateGraceMin) return { minutesLate, tier: 'ok' };
  if (minutesLate <= TECH_POLICY.lateMidMin) return { minutesLate, tier: 'soft' };
  if (minutesLate <= TECH_POLICY.lateSevereMin) return { minutesLate, tier: 'mid' };
  return { minutesLate, tier: 'severe' };
}

// Phân loại lúc trả việc (assessCancelAfterAccept của app); nhãn được ghi vào technician_assignment.end_reason.
// Thứ tự ưu tiên: ONWAY (đã đi / đang làm) > NEAR (còn <= 2 giờ tới giờ hẹn) > EARLY (quá 15 phút từ lúc nhận) > FREE.
export function assessRelease({ assignedAt, scheduledStart, onTheWay }, now = new Date()) {
  if (onTheWay) return { severity: 'ONWAY', label: 'Trả việc khi đã di chuyển / đang xử lý' };
  const sinceAccept = now - new Date(assignedAt || now);
  const nearSlot = scheduledStart != null && new Date(scheduledStart) - now <= TECH_POLICY.nearSlotMs;
  if (nearSlot) return { severity: 'NEAR', label: 'Trả việc sát giờ hẹn' };
  if (sinceAccept > TECH_POLICY.freeCancelMs) return { severity: 'EARLY', label: 'Trả việc sau 15 phút kể từ khi nhận' };
  return { severity: 'FREE', label: 'Trả việc trong 15 phút đầu' };
}
