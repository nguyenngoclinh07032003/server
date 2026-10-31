// Bộ trạng thái tạm thời cho luồng Customer/Technician.
// Schema chưa chốt status dictionary; cần thống nhất với luồng Office Staff/Manager trước khi phát hành.
export const REQUEST_STATUS = Object.freeze({
  PENDING: 'PENDING',
  CANCELLED: 'CANCELLED',
});

// Các trạng thái được coi là đã kết thúc, hiển thị trong lịch sử dịch vụ của khách hàng.
export const HISTORY_REQUEST_STATUSES = Object.freeze(['COMPLETED', 'CLOSED', 'CANCELLED']);

export const QUOTATION_STATUS = Object.freeze({
  SENT: 'SENT',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
});

export const QUOTATION_DECISION_METHOD = 'CUSTOMER_APP';

export const ASSIGNMENT_STATUS = Object.freeze({
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
});

export const EXTENSION_STATUS = Object.freeze({
  PENDING: 'PENDING',
});

