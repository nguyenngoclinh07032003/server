// Nội dung thông báo về ca làm, chấm công, vi phạm, kỳ công, bàn giao tiền và điều phối.
// Giờ hiển thị theo giờ Việt Nam (+07:00); chỉ đưa mã / thời gian / số tiền, không đưa dữ liệu cá nhân.
// VN_OFFSET_MS: 7 giờ tính bằng mili-giây, cộng vào giờ UTC để ra giờ Việt Nam.
const VN_OFFSET_MS = 7 * 3600_000;
// pad: thêm số 0 phía trước cho đủ 2 chữ số (vd. 8 -> "08").
const pad = (n) => String(n).padStart(2, '0');
// "08:00 21/11" theo giờ VN.
export function vnTime(value) {
  const d = new Date(new Date(value).getTime() + VN_OFFSET_MS);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} ${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}`;
}
// "21/11/2026" từ chuỗi ngày YYYY-MM-DD.
// Lưu ý: chỉ đảo chuỗi, không đổi múi giờ (nếu truyền Date/ISO UTC thì có thể lệch 1 ngày).
const vnDate = (day) => (day ? String(day).slice(0, 10).split('-').reverse().join('/') : '');
// Số tiền kiểu VN: 1.500.000đ.
const money = (v) => `${Number(v ?? 0).toLocaleString('en-US').replace(/,/g, '.')}đ`;
// Khoảng thời gian "08:00 21/11 – 12:00 21/11" theo giờ VN.
const range = (start, end) => `${vnTime(start)} – ${vnTime(end)}`;

// Mỗi hàm trả { type, icon, title, body } để truyền vào notifier.
export const workNotices = Object.freeze({
  shiftAssigned: (start, end) => ({
    type: 'SHIFT_ASSIGNED', icon: '🗓️', title: 'Bạn được xếp ca làm mới', body: `Ca ${range(start, end)}.`,
  }),
  shiftUpdated: (start, end, status) => ({
    type: 'SHIFT_UPDATED', icon: '🗓️', title: 'Ca làm của bạn đã thay đổi',
    body: `Ca ${range(start, end)}${status && status !== 'AVAILABLE' ? ` (trạng thái ${status})` : ''}.`,
  }),
  shiftCancelled: (start, end, reason) => ({
    type: 'SHIFT_CANCELLED', icon: '🗓️', title: 'Ca làm của bạn đã bị hủy',
    body: `Ca ${range(start, end)}${reason ? `. Lý do: ${reason}` : ''}.`,
  }),
  attendanceApproved: (date, shiftName) => ({
    type: 'ATTENDANCE_APPROVED', icon: '✅', title: 'Ca chấm công đã được duyệt',
    body: `${shiftName ? `${shiftName} ` : ''}ngày ${vnDate(date)}.`,
  }),
  attendanceRejected: (date, shiftName, reason) => ({
    type: 'ATTENDANCE_REJECTED', icon: '❌', title: 'Ca chấm công bị từ chối',
    body: `${shiftName ? `${shiftName} ` : ''}ngày ${vnDate(date)}. Lý do: ${reason}.`,
  }),
  attendanceOutsideOffice: (date, shiftName) => ({
    type: 'ATTENDANCE_OUTSIDE_OFFICE', icon: '📍', title: 'Có ca chấm công ngoài văn phòng chờ duyệt',
    body: `${shiftName ? `${shiftName} ` : ''}ngày ${vnDate(date)}. Xem chi tiết ở màn hình duyệt chấm công.`,
  }),
  violationRecorded: (date, fine) => ({
    type: 'VIOLATION_RECORDED', icon: '⚠️', title: 'Bạn bị ghi nhận một vi phạm',
    body: `Ngày ${vnDate(date)}${Number(fine) > 0 ? `, mức phạt ${money(fine)}` : ''}. Xem chi tiết ở mục Vi phạm.`,
  }),
  periodLocked: (name, from, to) => ({
    type: 'ATTENDANCE_PERIOD_LOCKED', icon: '🔒', title: name ? `Kỳ công ${name} đã được chốt` : 'Kỳ công đã được chốt',
    body: `Kỳ ${vnDate(from)} – ${vnDate(to)}: bảng công không còn chỉnh sửa được.`,
  }),
  handoverSubmitted: (handoverId, amount) => ({
    type: 'HANDOVER_SUBMITTED', icon: '💵', title: `Thợ nộp tiền mặt bàn giao #${handoverId}`,
    body: `Tổng ${money(amount)}, chờ văn phòng xác nhận.`,
  }),
  autoDispatchToggled: (enabled) => ({
    type: 'AUTO_DISPATCH_TOGGLED', icon: '⚙️',
    title: enabled ? 'Đã BẬT tự phân công thợ' : 'Đã TẮT tự phân công thợ',
    body: enabled ? 'Đơn mới sẽ được hệ thống tự gán thợ.' : 'Đơn mới chờ văn phòng phân công thủ công.',
  }),
  // Lịch ca NVVP: quản lý ghi / hủy nghỉ theo ca (kèm lý do).
  leaveRecorded: (date, shiftName, paid, reason) => ({
    type: 'LEAVE_RECORDED', icon: '🗓️', title: 'Lịch ca của bạn đã được cập nhật: nghỉ',
    body: `${shiftName} ngày ${vnDate(date)} (${paid ? 'có lương' : 'không lương — đã dùng hết ca phép tháng'}). Lý do: ${reason}.`,
  }),
  leaveCancelled: (date, shiftName, reason) => ({
    type: 'LEAVE_CANCELLED', icon: '↩️', title: 'Lịch ca của bạn đã được cập nhật: đi làm',
    body: `${shiftName} ngày ${vnDate(date)}: hủy nghỉ, bạn đi làm như lịch. Lý do: ${reason}.`,
  }),
  // Đội thợ (thợ chính + thợ phụ) của một đơn.
  supportAssigned: (requestCode) => ({
    type: 'JOB_ASSIGNED', icon: '🧰', title: `Bạn là thợ phụ · ${requestCode}`,
    body: 'Bạn được giao làm thợ phụ cho một phần dịch vụ của đơn. Mở app để xem giờ hẹn và phần việc.',
  }),
  supportRemoved: (requestCode) => ({
    type: 'JOB_REASSIGNED', icon: '↩️', title: `Bạn không còn trong đội của đơn ${requestCode}`,
    body: 'Phần việc thợ phụ của bạn đã được gỡ hoặc chuyển cho thợ khác. Bạn không cần đến nữa.',
  }),
  supportPartDone: (requestCode) => ({
    type: 'SUPPORT_PART_DONE', icon: '✅', title: `Thợ phụ đã xong phần việc · ${requestCode}`,
    body: 'Một thợ phụ đã báo xong phần việc của mình trong đơn.',
  }),
  teamIncomplete: (requestCode, missingCount) => ({
    type: 'REQUEST_NEEDS_DISPATCH', icon: '📋', title: `Đơn thiếu thợ phụ · ${requestCode}`,
    body: `Còn ${missingCount} danh mục dịch vụ chưa có thợ phụ trách. Vui lòng bổ sung thợ phụ.`,
  }),
});
