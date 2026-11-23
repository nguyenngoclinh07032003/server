// Ngưỡng hành trình của thợ — cùng ngưỡng với appmobile/src/constants/techPolicy.js.
// App đã bỏ điểm uy tín và khóa nhận việc: ở đây chỉ còn phân loại mức trễ / trả việc để lưu vào đơn.
// % bồi thường tiền và voucher xin lỗi KHÔNG nằm ở đây: công thức tiền thuộc AIAS Mức 1 (AGENTS.md).
// Object.freeze: khóa đối tượng để không ai sửa được ngưỡng lúc chạy; export để service, dispatch, app-config dùng chung.
export const TECH_POLICY = Object.freeze({
  // Thợ giữ tối đa 3 việc đang làm cùng lúc; nhận thêm sẽ bị chặn (lỗi TOO_MANY_ACTIVE_JOBS).
  maxActiveJobs: 3,
  // Mốc 15 phút (tính bằng mili-giây) để phân biệt trả việc "miễn phí" và trả việc muộn.
  freeCancelMs: 15 * 60 * 1000, // trả việc trong 15 phút đầu sau khi nhận
  // Mốc 2 giờ (mili-giây): trả việc khi còn ít hơn mốc này tới giờ hẹn = trả việc sát giờ.
  nearSlotMs: 2 * 60 * 60 * 1000, // còn < 2 giờ tới giờ hẹn
  // Trễ tới 10 phút vẫn coi là đúng giờ (mức 'ok').
  lateGraceMin: 10,
  // Trễ 11–20 phút: mức 'soft' (chỉ cảnh báo, không phát voucher).
  lateMidMin: 20,
  // Trễ 21–45 phút: mức 'mid'; trễ hơn 45 phút là mức 'severe'.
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
// Tính số phút trễ và mức trễ lúc thợ check-in; now mặc định là giờ hiện tại (test có thể truyền giờ giả).
export function assessLateness({ scheduledStart, scheduledEnd = null, acceptedAt = null }, now = new Date()) {
  // Đơn không có giờ hẹn thì không có mốc để tính trễ -> đúng giờ.
  if (!scheduledStart) return { minutesLate: 0, tier: 'ok' };
  // start: giờ bắt đầu khung hẹn, đổi ra mili-giây để so sánh.
  const start = new Date(scheduledStart).getTime();
  // accepted: lúc thợ nhận việc (mili-giây); không biết lúc nhận thì null.
  const accepted = acceptedAt ? new Date(acceptedAt).getTime() : null;
  // Thợ mới nhận việc chưa quá 45 phút -> coi như đang trên đường tới, không tính trễ.
  if (accepted != null && now - accepted <= 45 * MIN) return { minutesLate: 0, tier: 'ok' };
  // deadline: mốc bắt đầu tính trễ = cuối khung hẹn; không có cuối khung thì lấy đầu khung + 60 phút.
  const deadline = scheduledEnd ? new Date(scheduledEnd).getTime() : start + 60 * MIN;
  // Check-in trước hoặc đúng mốc -> đúng giờ.
  if (now <= deadline) return { minutesLate: 0, tier: 'ok' };
  // Số phút trễ tính từ mốc deadline, làm tròn xuống, không bao giờ âm.
  let minutesLate = Math.max(0, Math.floor((now - deadline) / MIN));
  // Ca điều phối gấp (nhận việc + 30 phút đi đường đã quá mốc): tính trễ từ lúc nhận + 30 phút cho công bằng với thợ.
  if (accepted != null && accepted + 30 * MIN > deadline) {
    // Tính lại số phút trễ theo mốc "nhận việc + 30 phút".
    minutesLate = Math.max(0, Math.floor((now - (accepted + 30 * MIN)) / MIN));
  }
  // Số phút trễ ghi nhận tối đa 60 phút (giống app).
  minutesLate = Math.min(minutesLate, 60);
  // Trễ ≤ 10 phút -> 'ok' (trong thời gian cho phép).
  if (minutesLate <= TECH_POLICY.lateGraceMin) return { minutesLate, tier: 'ok' };
  // Trễ 11–20 phút -> 'soft' (trễ nhẹ, chỉ cảnh báo).
  if (minutesLate <= TECH_POLICY.lateMidMin) return { minutesLate, tier: 'soft' };
  // Trễ 21–45 phút -> 'mid' (khách được voucher TRE20).
  if (minutesLate <= TECH_POLICY.lateSevereMin) return { minutesLate, tier: 'mid' };
  // Trễ hơn 45 phút -> 'severe' (khách được voucher TRE50).
  return { minutesLate, tier: 'severe' };
}

// Phân loại lúc trả việc (assessCancelAfterAccept của app); nhãn được ghi vào technician_assignment.end_reason.
export function assessRelease({ assignedAt, scheduledStart, onTheWay }, now = new Date()) {
  // Thợ đã bấm xuất phát hoặc đang làm mà trả việc -> mức nặng nhất ONWAY (khách nhận voucher XINLOI).
  if (onTheWay) return { severity: 'ONWAY', label: 'Trả việc khi đã di chuyển / đang xử lý' };
  // sinceAccept: số mili-giây từ lúc nhận việc tới giờ (thiếu assignedAt thì coi như vừa nhận, bằng 0).
  const sinceAccept = now - new Date(assignedAt || now);
  // nearSlot: đơn có giờ hẹn và chỉ còn ≤ 2 giờ nữa là tới giờ hẹn.
  const nearSlot = scheduledStart != null && new Date(scheduledStart) - now <= TECH_POLICY.nearSlotMs;
  // Trả việc sát giờ hẹn -> NEAR (khách nhận voucher XINLOI20).
  if (nearSlot) return { severity: 'NEAR', label: 'Trả việc sát giờ hẹn' };
  // Nhận đã quá 15 phút mới trả -> EARLY (chỉ ghi nhận, không phát voucher).
  if (sinceAccept > TECH_POLICY.freeCancelMs) return { severity: 'EARLY', label: 'Trả việc sau 15 phút kể từ khi nhận' };
  // Còn lại: trả trong 15 phút đầu -> FREE (không bị tính gì).
  return { severity: 'FREE', label: 'Trả việc trong 15 phút đầu' };
}
