// Nội dung thông báo về ca làm, chấm công, vi phạm, kỳ công, bàn giao tiền và điều phối.
// Giờ hiển thị theo giờ Việt Nam (+07:00); chỉ đưa mã / thời gian / số tiền, không đưa dữ liệu cá nhân.
const VN_OFFSET_MS = 7 * 3600_000;
const pad = (n) => String(n).padStart(2, '0');
// "08:00 21/11" theo giờ VN.
export function vnTime(value) {
  const d = new Date(new Date(value).getTime() + VN_OFFSET_MS);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} ${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}`;
}
// "21/11/2026" từ chuỗi ngày YYYY-MM-DD.
const vnDate = (day) => (day ? String(day).slice(0, 10).split('-').reverse().join('/') : '');
const money = (v) => `${Number(v ?? 0).toLocaleString('en-US').replace(/,/g, '.')}đ`;
const range = (start, end) => `${vnTime(start)} – ${vnTime(end)}`;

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
});
