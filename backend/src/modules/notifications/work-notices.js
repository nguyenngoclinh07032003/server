// Nội dung thông báo về ca làm, chấm công, vi phạm, kỳ công, bàn giao tiền và điều phối.
// Giờ hiển thị theo giờ Việt Nam (+07:00); chỉ đưa mã / thời gian / số tiền, không đưa dữ liệu cá nhân.
// VN_OFFSET_MS: 7 giờ tính bằng mili-giây, cộng vào giờ UTC để ra giờ Việt Nam.
const VN_OFFSET_MS = 7 * 3600_000;
// pad: thêm số 0 phía trước cho đủ 2 chữ số (vd. 8 -> "08").
const pad = (n) => String(n).padStart(2, '0');
// "08:00 21/11" theo giờ VN.
export function vnTime(value) {
  // d: thời điểm đã cộng 7 giờ; đọc bằng các hàm getUTC* để không phụ thuộc múi giờ của máy chủ.
  const d = new Date(new Date(value).getTime() + VN_OFFSET_MS);
  // Ghép thành "giờ:phút ngày/tháng".
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} ${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}`;
}
// "21/11/2026" từ chuỗi ngày YYYY-MM-DD.
// Lấy 10 ký tự đầu, tách theo dấu "-", đảo ngược thứ tự rồi nối bằng "/"; không có ngày thì chuỗi rỗng.
const vnDate = (day) => (day ? String(day).slice(0, 10).split('-').reverse().join('/') : '');
// money: định dạng tiền kiểu Việt Nam, dùng dấu chấm phân cách hàng nghìn và chữ "đ" (vd. 50.000đ).
const money = (v) => `${Number(v ?? 0).toLocaleString('en-US').replace(/,/g, '.')}đ`;
// range: khoảng thời gian ca làm "giờ bắt đầu – giờ kết thúc".
const range = (start, end) => `${vnTime(start)} – ${vnTime(end)}`;

// Các mẫu thông báo công việc; Object.freeze khóa lại để không bị sửa khi chạy.
export const workNotices = Object.freeze({
  // Thợ được xếp ca mới (start, end = giờ bắt đầu/kết thúc ca).
  shiftAssigned: (start, end) => ({
    // Loại, biểu tượng lịch, tiêu đề và nội dung có khung giờ ca.
    type: 'SHIFT_ASSIGNED', icon: '🗓️', title: 'Bạn được xếp ca làm mới', body: `Ca ${range(start, end)}.`,
  }),
  // Ca làm bị thay đổi; status = trạng thái mới của ca.
  shiftUpdated: (start, end, status) => ({
    // Loại, biểu tượng, tiêu đề.
    type: 'SHIFT_UPDATED', icon: '🗓️', title: 'Ca làm của bạn đã thay đổi',
    // Nội dung có khung giờ; nếu trạng thái khác AVAILABLE thì ghi thêm trạng thái.
    body: `Ca ${range(start, end)}${status && status !== 'AVAILABLE' ? ` (trạng thái ${status})` : ''}.`,
  }),
  // Ca làm bị hủy; reason = lý do hủy (nếu có).
  shiftCancelled: (start, end, reason) => ({
    // Loại, biểu tượng, tiêu đề.
    type: 'SHIFT_CANCELLED', icon: '🗓️', title: 'Ca làm của bạn đã bị hủy',
    // Nội dung có khung giờ và lý do (nếu có).
    body: `Ca ${range(start, end)}${reason ? `. Lý do: ${reason}` : ''}.`,
  }),
  // Chấm công được duyệt; date = ngày làm, shiftName = tên ca.
  attendanceApproved: (date, shiftName) => ({
    // Loại, biểu tượng dấu tích, tiêu đề.
    type: 'ATTENDANCE_APPROVED', icon: '✅', title: 'Ca chấm công đã được duyệt',
    // Nội dung: tên ca (nếu có) và ngày.
    body: `${shiftName ? `${shiftName} ` : ''}ngày ${vnDate(date)}.`,
  }),
  // Chấm công bị từ chối kèm lý do.
  attendanceRejected: (date, shiftName, reason) => ({
    // Loại, biểu tượng dấu X, tiêu đề.
    type: 'ATTENDANCE_REJECTED', icon: '❌', title: 'Ca chấm công bị từ chối',
    // Nội dung: tên ca, ngày và lý do từ chối.
    body: `${shiftName ? `${shiftName} ` : ''}ngày ${vnDate(date)}. Lý do: ${reason}.`,
  }),
  // Báo người duyệt: có ca chấm công ngoài văn phòng đang chờ duyệt.
  attendanceOutsideOffice: (date, shiftName) => ({
    // Loại, biểu tượng ghim vị trí, tiêu đề.
    type: 'ATTENDANCE_OUTSIDE_OFFICE', icon: '📍', title: 'Có ca chấm công ngoài văn phòng chờ duyệt',
    // Nội dung: tên ca, ngày và hướng dẫn nơi xem chi tiết.
    body: `${shiftName ? `${shiftName} ` : ''}ngày ${vnDate(date)}. Xem chi tiết ở màn hình duyệt chấm công.`,
  }),
  // Ghi nhận vi phạm; fine = số tiền phạt.
  violationRecorded: (date, fine) => ({
    // Loại, biểu tượng cảnh báo, tiêu đề.
    type: 'VIOLATION_RECORDED', icon: '⚠️', title: 'Bạn bị ghi nhận một vi phạm',
    // Nội dung: ngày; có tiền phạt > 0 thì ghi thêm mức phạt.
    body: `Ngày ${vnDate(date)}${Number(fine) > 0 ? `, mức phạt ${money(fine)}` : ''}. Xem chi tiết ở mục Vi phạm.`,
  }),
  // Kỳ công đã chốt; name = tên kỳ, from/to = ngày bắt đầu/kết thúc kỳ.
  periodLocked: (name, from, to) => ({
    // Loại, biểu tượng khóa, tiêu đề (có tên kỳ thì ghi tên).
    type: 'ATTENDANCE_PERIOD_LOCKED', icon: '🔒', title: name ? `Kỳ công ${name} đã được chốt` : 'Kỳ công đã được chốt',
    // Nội dung: khoảng ngày của kỳ và việc bảng công không sửa được nữa.
    body: `Kỳ ${vnDate(from)} – ${vnDate(to)}: bảng công không còn chỉnh sửa được.`,
  }),
  // Thợ nộp tiền mặt bàn giao; handoverId = mã phiếu, amount = tổng tiền.
  handoverSubmitted: (handoverId, amount) => ({
    // Loại, biểu tượng tiền, tiêu đề có mã phiếu.
    type: 'HANDOVER_SUBMITTED', icon: '💵', title: `Thợ nộp tiền mặt bàn giao #${handoverId}`,
    // Nội dung: tổng tiền và trạng thái chờ văn phòng xác nhận.
    body: `Tổng ${money(amount)}, chờ văn phòng xác nhận.`,
  }),
  // Bật/tắt tự phân công thợ; enabled = true là bật.
  autoDispatchToggled: (enabled) => ({
    // Loại và biểu tượng bánh răng.
    type: 'AUTO_DISPATCH_TOGGLED', icon: '⚙️',
    // Tiêu đề theo trạng thái bật/tắt.
    title: enabled ? 'Đã BẬT tự phân công thợ' : 'Đã TẮT tự phân công thợ',
    // Nội dung giải thích đơn mới sẽ được xử lý thế nào.
    body: enabled ? 'Đơn mới sẽ được hệ thống tự gán thợ.' : 'Đơn mới chờ văn phòng phân công thủ công.',
  }),
});
