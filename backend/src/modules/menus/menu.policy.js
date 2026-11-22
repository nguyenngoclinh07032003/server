import { PERMISSIONS as P } from '../../shared/constants/permissions.js';

/**
 * Trang web quản trị -> quyền mà API chính của trang kiểm tra (requirePermission ở backend).
 *
 * Vì sao cần: menu gắn quyền tự chọn trên trang Quản lý menu, API gắn quyền trong code. Hai chỗ lệch nhau
 * là ra lỗi "thấy menu nhưng bấm vào 403" (vd mục "Yêu cầu dịch vụ" gắn request.read.all trong khi
 * GET /office/requests/all đòi request.manage). Với các trang trong bảng này:
 *   sidebar (GET /menu) ẩn/hiện theo ĐÚNG quyền dưới đây, bỏ qua quyền đang lưu trong DB, nên bật / tắt quyền
 *   trên màn phân quyền là menu đổi theo. Trang Quản lý menu vẫn lưu được mọi quyền (không chặn).
 * Thêm trang mới cho văn phòng / quản trị: thêm một dòng vào đây, cùng quyền với route của trang.
 */
export const PAGE_PERMISSIONS = Object.freeze({
  // Mảng = có 1 trong các quyền là hiện menu, và cũng vào được trang (API xem đơn nhận 1 trong 2 quyền).
  '/admin/orders': [P.REQUEST_READ_ALL, P.REQUEST_MANAGE],             // GET /office/requests/all
  '/service-requests': [P.REQUEST_READ_ALL, P.REQUEST_MANAGE],        // path của mục "Yêu cầu dịch vụ" trên VPS (menu_key service_requests)
  '/admin/technicians': P.REQUEST_MANAGE,        // Điều phối (chỉ request.manage): GET /office/requests/:id/candidates, POST .../assign
  '/admin/services': P.SERVICE_READ,             // GET /services
  '/admin/service-categories': P.CATEGORY_READ,  // GET /service-categories
  '/admin/employees': P.USER_READ_ALL,           // GET /users
  '/admin/customers': P.CUSTOMER_READ,           // GET /admin/accounts
  '/admin/roles': P.ROLE_READ,                   // GET /roles
  '/admin/menus': P.MENU_MANAGE,                 // GET /menu/admin
  '/admin/reports': P.REPORT_READ,               // GET /reports/*
  '/admin/schedule': [P.REQUEST_READ_ALL, P.REQUEST_MANAGE],          // Lịch ca thợ: GET /office/shifts/schedule
  '/admin/receivables': [P.REQUEST_READ_ALL, P.REQUEST_MANAGE],       // Công nợ: GET /office/receivables
  // Chấm công + lương (11/2026). Mảng: nhân viên thấy phần của mình, quản lý thấy toàn công ty.
  '/attendance': [P.ATTENDANCE_CLOCK_OWN, P.ATTENDANCE_READ_ALL],     // GET /attendance/me | /attendance
  '/attendance/shifts': P.ATTENDANCE_CONFIG_MANAGE,                   // POST/PATCH/DELETE /shifts
  '/violations': [P.ATTENDANCE_CLOCK_OWN, P.VIOLATION_READ],          // GET /violations/me | /violations
  '/salaries/config': P.SALARY_CONFIG_READ,                           // GET /attendance/periods (+ cấu hình lương sau)
  // Mục menu đang TẮT trên VPS (18/11): gắn sẵn quyền để bật lên không hiện cho mọi tài khoản.
  '/quotations': [P.REQUEST_READ_ALL, P.REQUEST_MANAGE],              // báo giá xem qua GET /office/requests/:id (thợ lập báo giá)
  '/jobs/monitoring': P.REPORT_READ,             // GET /reports/jobs (giám sát công việc - Manager)
  '/acceptance-invoices': [P.REQUEST_READ_ALL, P.REQUEST_MANAGE],     // /office/requests/:id/acceptance-records, /invoices
  '/repair-results/review': [P.REQUEST_READ_ALL, P.REQUEST_MANAGE],   // GET /office/requests (hàng chờ), POST /:id/acceptance
  '/payments': [P.REQUEST_READ_ALL, P.REQUEST_MANAGE],                // GET /office/requests/:id/bill, POST /:id/payments/confirm
  '/warranties': [P.REQUEST_READ_ALL, P.REQUEST_MANAGE],              // POST /office/requests/:id/warranty-decision
});

/** Bỏ query/hash và dấu "/" cuối để "/admin/orders/?tab=1" vẫn khớp "/admin/orders". */
export function normalizeMenuPath(path) {
  if (!path) return null;
  const clean = String(path).split(/[?#]/)[0].replace(/\/+$/, '');
  return clean || '/';
}

/** Quyền bắt buộc của trang mà mục menu trỏ tới; null = trang không có trong bảng. */
export function pagePermission(path) {
  return PAGE_PERMISSIONS[normalizeMenuPath(path)] ?? null;
}
