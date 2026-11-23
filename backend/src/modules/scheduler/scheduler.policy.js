// Mốc thời gian của tác vụ định kỳ (phút / giờ). Đổi ở đây, không cần sửa logic.
// scheduler.service.js đọc object này; Object.freeze để không chỗ nào lỡ tay sửa mốc lúc đang chạy.
export const SCHEDULER_POLICY = Object.freeze({
  // Chu kỳ quét.
  // 60_000 ms = 60 giây: cứ mỗi phút chạy một lượt đủ các tác vụ.
  intervalMs: 60_000,
  // Số mục xử lý tối đa mỗi loại trong một lượt (lượt sau xử lý tiếp).
  batchSize: 50,
  // Đơn chưa có thợ: báo văn phòng sau 30 phút kể từ lúc mở cho thợ tự nhận (hoặc lúc tạo),
  // hoặc sớm hơn nếu chỉ còn ≤ 2 giờ tới giờ hẹn. Quá giờ hẹn vẫn chưa có thợ -> hệ thống tự hủy.
  unassignedAlertAfterMin: 30,
  // 120 phút = 2 giờ trước giờ hẹn mà vẫn chưa có thợ -> báo văn phòng ngay.
  unassignedAlertBeforeAppointmentMin: 120,
  // Báo giá khách chưa trả lời: nhắc sau 30 phút; hết hạn sau 24 giờ (báo giá trước khi thợ đi: hết hạn ngay khi tới giờ hẹn).
  quoteRemindAfterMin: 30,
  // Quá 24 giờ khách không phản hồi báo giá -> hệ thống tự hủy đơn.
  quoteExpireAfterHours: 24,
  // Đã tới giờ hẹn mà thợ chưa bấm xuất phát: báo văn phòng, thợ và khách (một lần).
  // 0 phút = báo ngay khi vừa tới giờ hẹn, không chờ thêm.
  lateDepartureAfterMin: 0,
  // Nhắc hạn bảo hành (D-7, D-3, D-1) mỗi ngày sau 08:30 giờ VN.
  // Các mốc "còn 7 / 3 / 1 ngày" trước ngày hết bảo hành.
  warrantyReminderDays: [7, 3, 1],
  // 8.5 = 8 giờ 30 phút sáng giờ Việt Nam (để không nhắn khách lúc nửa đêm).
  warrantyReminderHourVn: 8.5,
});
