// Mốc thời gian của tác vụ định kỳ (phút / giờ). Đổi ở đây, không cần sửa logic.
// scheduler.service.js đọc object này; Object.freeze để không chỗ nào lỡ tay sửa mốc lúc đang chạy.
export const SCHEDULER_POLICY = Object.freeze({
  // Chu kỳ quét.
  intervalMs: 60_000,
  // Thời hạn khóa Redis của một lượt (nhiều bản backend chỉ một bản chạy); dài hơn hẳn một lượt bình thường,
  // bản giữ khóa chết giữa chừng thì sau mốc này bản khác chạy tiếp.
  lockTtlMs: 5 * 60_000,
  // Chạy xong một lượt thì giữ khóa thêm (intervalMs - holdMarginMs) để mỗi chu kỳ chỉ một bản chạy;
  // chừa 5 giây (tối đa 10% chu kỳ) để nhịp kế tiếp của chính bản đó (hoặc bản khác) giành lại được khóa đúng hạn.
  holdMarginMs: 5_000,
  // Số mục xử lý tối đa mỗi loại trong một lượt (lượt sau xử lý tiếp).
  batchSize: 50,
  // Đơn chưa có thợ: báo văn phòng sau 30 phút kể từ lúc mở cho thợ tự nhận (hoặc lúc tạo),
  // hoặc sớm hơn nếu chỉ còn ≤ 2 giờ tới giờ hẹn.
  unassignedAlertAfterMin: 30,
  unassignedAlertBeforeAppointmentMin: 120,
  // Đơn chưa có thợ (27/11/2026): trước giờ hẹn thì GIỮ đơn chờ thợ (văn phòng được báo REQUEST_UNASSIGNED để gán tay);
  // đã tới / quá giờ hẹn mà vẫn chưa có thợ -> tự hủy như bình thường (0 = hủy ngay khi tới giờ hẹn).
  // Số giờ > 0: chờ thêm ngần ấy giờ sau giờ hẹn mới hủy; null: không bao giờ tự hủy.
  unassignedCancelAfterHours: 0,
  // Báo giá khách chưa trả lời: nhắc sau 30 phút; hết hạn sau 24 giờ (báo giá trước khi thợ đi: hết hạn ngay khi tới giờ hẹn).
  quoteRemindAfterMin: 30,
  quoteExpireAfterHours: 24,
  // Đã tới giờ hẹn mà thợ chưa bấm xuất phát: báo văn phòng, thợ và khách (một lần).
  lateDepartureAfterMin: 0,
  // Nhắc hạn bảo hành (D-7, D-3, D-1) mỗi ngày sau 08:30 giờ VN.
  warrantyReminderDays: [7, 3, 1],
  warrantyReminderHourVn: 8.5,
});
