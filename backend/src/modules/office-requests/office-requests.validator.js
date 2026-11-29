import { z } from 'zod';
import { isoDateTime, pageFields, ID_PATTERN } from '../../shared/utils/validation.js';


// Nhóm trạng thái cho danh sách đơn của văn phòng (ngoài các mã trạng thái cụ thể).
export const STATUS_GROUPS = Object.freeze({
  WAITING_TECHNICIAN: ['RECEIVED'],
  IN_SERVICE: ['ASSIGNED', 'IN_PROGRESS', 'DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR', 'OUT_OF_WARRANTY'],
  AWAITING_PAYMENT: ['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW'],
  AWAITING_ACCEPTANCE: ['READY_FOR_ACCEPTANCE'],
  WARRANTY_REVIEW: ['WARRANTY_PENDING'],
  COMPLETED: ['COMPLETED'],
  CANCELLED: ['CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF'],
});
const ALL_STATUSES = [...new Set(Object.values(STATUS_GROUPS).flat())];

// Query của GET /office/requests/all: status nhận 'ALL', tên nhóm (STATUS_GROUPS) hoặc một mã trạng thái cụ thể.
export const officeListQuerySchema = z.object({
  status: z.enum(['ALL', ...Object.keys(STATUS_GROUPS), ...ALL_STATUSES]).default('ALL'),
  // Tìm theo mã đơn, tên hoặc SĐT người liên hệ.
  search: z.string().trim().max(100).optional(),
  request_type: z.enum(['STANDARD', 'WARRANTY']).optional(),
  source: z.enum(['APP', 'HOTLINE', 'REWORK']).optional(),
  // Lịch sử dịch vụ của một khách (SUC-104): customer_id lấy từ chi tiết đơn / danh sách khách.
  customer_id: z.string().regex(ID_PATTERN, 'customer_id must be a valid positive integer.').optional(),
  // Cùng mục đích nhưng theo mã tài khoản của khách (trang Khách hàng chỉ có user_id, không có customer_id).
  customer_user_id: z.string().regex(ID_PATTERN, 'customer_user_id must be a valid positive integer.').optional(),
  // Sắp xếp danh sách (SUC-025); mặc định mới tạo trước.
  sort: z.enum(['created_at', 'updated_at', 'preferred_time', 'request_code']).default('created_at'),
  order: z.enum(['asc', 'desc']).default('desc'),
  ...pageFields(),
}).strict();

// Body hủy đơn: lý do 5–500 ký tự.
export const officeCancelSchema = z.object({
  reason: z.string().trim().min(5, 'Cancellation reason must be at least 5 characters.').max(500, 'Cancellation reason must be at most 500 characters.'),
}).strict();

// Đơn khắc phục: văn phòng đã gọi xác nhận với khách, chốt giờ hẹn và nội dung lỗi.
export const reworkSchema = z.object({
  preferred_time: isoDateTime,
  preferred_time_end: isoDateTime.optional().nullable(),
  note: z.string().trim().min(5, 'Describe the issue in at least 5 characters.').max(1000, 'Note must be at most 1000 characters.'),
  // Văn phòng chủ động đặt vào Chủ nhật / ngày lễ (việc gấp); không gửi = bị chặn.
  allow_non_working_day: z.boolean().optional(),
  // Văn phòng chủ động đặt ngoài khung nhận lịch (< 45 phút, ngoài 08:00–20:00, quá 7 ngày); không gửi = bị chặn.
  allow_outside_booking_window: z.boolean().optional(),
}).strict().refine((d) => !d.preferred_time_end || (new Date(d.preferred_time_end) > new Date(d.preferred_time)
  && new Date(d.preferred_time_end) - new Date(d.preferred_time) <= 12 * 3600 * 1000),
{ message: 'End time must be after start time (window of at most 12 hours).', path: ['preferred_time_end'] });
