import { vnParts, vnYmd, diffDaysYmd } from '../../shared/utils/vn-date.js';

// Khung giờ nhận lịch hẹn (nhóm chốt 29/11/2026, khớp app appmobile/src/utils/dateTime.js):
//  - đặt trước ít nhất 45 phút (thợ chuẩn bị + di chuyển);
//  - giờ bắt đầu trong 08:00–20:00 giờ VN (tính cả 20:00, app cho chọn tới 20:00);
//  - tối đa 7 ngày tính cả hôm nay (hôm nay .. hôm nay + 6, ngày VN).
// Áp dụng cho khách và văn phòng; văn phòng vượt được bằng allow_outside_booking_window (việc gấp / hẹn xa theo yêu cầu khách).
export const BOOKING_WINDOW = Object.freeze({
  leadMinutes: 45,
  openMinute: 8 * 60,
  closeMinute: 20 * 60,
  maxDaysAhead: 7,
});

/**
 * Lý do thời điểm `at` nằm ngoài khung nhận lịch: 'TOO_SOON' | 'OUTSIDE_HOURS' | 'TOO_FAR'; null = hợp lệ.
 * now: thời điểm hiện tại (truyền vào để test).
 */
export function bookingWindowViolation(at, now = new Date()) {
  const start = new Date(at);
  if (start.getTime() - now.getTime() < BOOKING_WINDOW.leadMinutes * 60_000) return 'TOO_SOON';
  const vn = vnParts(start);
  const minute = vn.hour * 60 + vn.minute;
  if (minute < BOOKING_WINDOW.openMinute || minute > BOOKING_WINDOW.closeMinute) return 'OUTSIDE_HOURS';
  if (diffDaysYmd(vnYmd(now), vn.ymd) > BOOKING_WINDOW.maxDaysAhead - 1) return 'TOO_FAR';
  return null;
}
