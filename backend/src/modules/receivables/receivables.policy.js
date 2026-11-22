// Ngưỡng nghiệp vụ công nợ (nhóm chốt 22/11/2026).
export const RECEIVABLE_POLICY = Object.freeze({
  // Hạn trả mặc định = ngày đơn bắt đầu còn nợ (giờ Việt Nam) + số ngày này; văn phòng sửa được khi ghi nhắc nợ.
  DUE_DAYS: 7,
});

const VN_OFFSET_MS = 7 * 3600_000;

// Ngày hôm nay theo giờ Việt Nam, dạng YYYY-MM-DD.
export function vnToday(now = new Date()) {
  return new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

// Hạn trả mặc định tính từ thời điểm now.
export function defaultDueDate(now = new Date()) {
  return new Date(now.getTime() + VN_OFFSET_MS + RECEIVABLE_POLICY.DUE_DAYS * 86_400_000).toISOString().slice(0, 10);
}
