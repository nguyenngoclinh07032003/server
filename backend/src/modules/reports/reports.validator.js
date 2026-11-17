import { z } from 'zod';
import { STATUS_GROUPS } from '../office-requests/office-requests.validator.js';

// Kỳ báo cáo tối đa (ngày) để truy vấn tổng hợp không quét quá nhiều dữ liệu.
export const MAX_PERIOD_DAYS = 366;
// Kỳ mặc định khi không gửi from/to: 30 ngày gần nhất tính cả hôm nay (giờ Việt Nam).
export const DEFAULT_PERIOD_DAYS = 30;

// Ngày theo giờ Việt Nam, dạng YYYY-MM-DD; chặn ngày không tồn tại (2026-02-30).
// Zod vẫn chạy refine khi regex đã sai -> tự kiểm định dạng trước, tránh Date không hợp lệ ném RangeError.
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = z.string().regex(DAY_RE, 'Date must use the YYYY-MM-DD format.')
  .refine((v) => {
    if (!DAY_RE.test(v)) return true;
    const ms = Date.parse(`${v}T00:00:00Z`);
    return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(v);
  }, 'Invalid date.');

export const periodSchema = z.object({
  from: day.optional(),
  to: day.optional(),
}).strict();

// Danh sách việc cho Manager:
//   OPEN      mọi đơn chưa đóng (lọc theo trạng thái / thợ)
//   PENDING   chưa có thợ, hoặc có thợ nhưng thợ chưa xuất phát
//   OVERDUE   đã tới giờ hẹn mà thợ chưa check-in
//   FOLLOW_UP thợ đã ghi cần tái khám (chờ linh kiện...)
export const JOB_VIEWS = Object.freeze(['OPEN', 'PENDING', 'OVERDUE', 'FOLLOW_UP']);
const OPEN_STATUSES = Object.entries(STATUS_GROUPS)
  .filter(([group]) => !['COMPLETED', 'CANCELLED'].includes(group))
  .flatMap(([, statuses]) => statuses);
export const CLOSED_STATUSES = Object.freeze([...STATUS_GROUPS.COMPLETED, ...STATUS_GROUPS.CANCELLED]);

export const jobsQuerySchema = z.object({
  view: z.enum(JOB_VIEWS).default('OPEN'),
  status: z.enum(OPEN_STATUSES).optional(),
  technician_id: z.string().regex(/^[1-9]\d{0,18}$/, 'ID must be a valid positive integer.').optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();
