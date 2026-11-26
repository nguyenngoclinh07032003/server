import { z } from 'zod';
import { pageFields } from '../../shared/utils/validation.js';

// GET /office/warranties — sổ thẻ bảo hành điện tử (tài liệu bảo hành 2 giai đoạn, mục 4.1).
// phase: lọc theo giai đoạn hiện tại (tính theo ngày VN); search: mã đơn, tên hoặc SĐT người liên hệ.
export const WARRANTY_LIST_PHASES = ['ALL', 'PENDING', 'FREE_WARRANTY', 'MEMBERSHIP_SUPPORT', 'EXPIRED'];

export const warrantyListQuerySchema = z.object({
  phase: z.enum(WARRANTY_LIST_PHASES).default('ALL'),
  search: z.string().trim().max(100).optional(),
  ...pageFields(),
}).strict();
