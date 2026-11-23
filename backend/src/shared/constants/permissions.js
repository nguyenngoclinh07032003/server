/**
 * Danh mục quyền (permission_code) mà API đang dùng để chặn endpoint, và ma trận mặc định
 * role -> quyền.
 *
 * NGUỒN DỮ LIỆU THẬT là bảng hrmss.role_permission (sửa được qua PUT /roles/:id/permissions).
 * File này chỉ là:
 *   - danh sách mã quyền để route khai báo (tránh gõ sai chuỗi),
 *   - bản sao của dữ liệu seed trong database/seed.sql (phần "Quyền RBAC")
 *     (test/permissions-catalog.test.js đối chiếu hai bên phải khớp),
 *   - ma trận dự phòng khi sessionService được inject trong test không có permissionsFor().
 *
 * Ma trận mặc định được dựng sao cho AI ĐANG VÀO ĐƯỢC endpoint nào thì sau khi chuyển từ
 * requireAnyRole sang requirePermission vẫn vào được đúng endpoint đó - không mở thêm,
 * không khóa bớt.
 */

// PERMISSIONS: tên hằng (viết hoa) -> mã quyền lưu trong DB. Route viết PERMISSIONS.REQUEST_READ_OWN thay vì gõ chuỗi tay.
// Object.freeze: khóa lại để không chỗ nào sửa nhầm mã quyền lúc chạy.
export const PERMISSIONS = Object.freeze({
  // Tài khoản (/admin/accounts, /users)
  // account.read: xem danh sách mọi tài khoản trên web quản trị.
  ACCOUNT_READ: 'account.read',
  // Chỉ xem tài khoản KHÁCH HÀNG qua /admin/accounts (không thấy nhân viên, ADMIN).
  CUSTOMER_READ: 'customer.read',
  // Tạo tài khoản KHÁCH HÀNG hộ khách (POST /admin/accounts/customers).
  CUSTOMER_CREATE: 'customer.create',
  // account.delete: xóa tài khoản (DELETE /admin/accounts/:id).
  ACCOUNT_DELETE: 'account.delete',
  // Nhóm nhân sự (/users): xem tất cả, tạo, đổi trạng thái tài khoản (user.update), sửa hồ sơ / đặt lại mật khẩu
  // (user.manage), gán vai trò, quản lý chức vụ.
  USER_READ_ALL: 'user.read.all',
  USER_CREATE: 'user.create',
  USER_UPDATE: 'user.update',
  USER_MANAGE: 'user.manage',
  USER_ROLE_ASSIGN: 'user.role.assign',
  POSITION_MANAGE: 'position.manage',
  // Vai trò, quyền, menu
  // Xem danh sách vai trò, xem danh mục quyền, tạo/sửa vai trò, sửa ma trận quyền, quản lý menu web.
  ROLE_READ: 'role.read',
  PERMISSION_READ: 'permission.read',
  ROLE_MANAGE: 'role.manage',
  ROLE_PERMISSION_MANAGE: 'role.permission.manage',
  MENU_MANAGE: 'menu.manage',
  // Danh mục dịch vụ, chuyên môn thợ
  // Tạo / sửa / bật tắt dịch vụ và nhóm dịch vụ.
  SERVICE_MANAGE: 'service.manage',
  CATEGORY_MANAGE: 'category.manage',
  // Chỉ xem dịch vụ / danh mục bản quản trị (gồm mục đã ẩn); không tạo/sửa/bật tắt.
  SERVICE_READ: 'service.read',
  CATEGORY_READ: 'category.read',
  // Xem / gán chuyên môn cho thợ (thợ nào sửa được dịch vụ nào).
  SPECIALTY_READ: 'specialty.read',
  SPECIALTY_MANAGE: 'specialty.manage',
  // App khách hàng
  // Xem đơn của chính mình, đặt / thao tác đơn của chính mình, quản lý sổ địa chỉ của chính mình.
  REQUEST_READ_OWN: 'request.read.own',
  REQUEST_CREATE_OWN: 'request.create.own',
  ADDRESS_MANAGE_OWN: 'address.manage.own',
  // App kỹ thuật viên
  // Xem việc được giao cho mình, cập nhật lượt sửa (xuất phát, chẩn đoán, báo giá...) của việc mình, gửi vị trí GPS của mình.
  REQUEST_READ_ASSIGNED: 'request.read.assigned',
  VISIT_UPDATE_ASSIGNED: 'visit.update.assigned',
  LOCATION_UPDATE_OWN: 'location.update.own',
  // Ảnh hiện trường / ảnh đơn (khách + thợ)
  ATTACHMENT_UPLOAD: 'attachment.upload',
  // Văn phòng: nghiệm thu đơn, thẩm định bảo hành (/office/requests). Mã có sẵn trong seed gốc.
  REQUEST_MANAGE: 'request.manage',
  // Nhân viên văn phòng: xem đơn + thao tác (thu tiền, nghiệm thu, hủy, hotline...), KHÔNG giao / đổi thợ.
  // request.manage = như trên + điều phối (giao / đổi thợ). Bảng nhóm chốt 18/11/2026.
  REQUEST_READ_ALL: 'request.read.all',
  // Báo cáo vận hành (/reports). Mã có sẵn trong seed gốc; mặc định chỉ MANAGER.
  REPORT_READ: 'report.read',
  // Chấm công (/attendance, /shifts, /violations). clock.own: tự vào ca, xem công + vi phạm của mình
  // (3 role nhân sự; ADMIN không chấm công). manage: ghi nhận ca hộ, ngày nghỉ. review: duyệt / từ chối ca.
  // read.all: xem bảng công của mọi người.
  ATTENDANCE_CLOCK_OWN: 'attendance.clock.own',
  ATTENDANCE_READ_ALL: 'attendance.read.all',
  ATTENDANCE_MANAGE: 'attendance.manage',
  ATTENDANCE_REVIEW: 'attendance.review',
  // Danh mục ca văn phòng.
  ATTENDANCE_CONFIG_MANAGE: 'attendance.config.manage',
  // Xem vi phạm chấm công / tạo, sửa, xóa vi phạm.
  VIOLATION_READ: 'violation.read',
  VIOLATION_MANAGE: 'violation.manage',
  // Cấu hình lương + kỳ công (/attendance/periods).
  SALARY_CONFIG_READ: 'salary.config.read',
  SALARY_CONFIG_MANAGE: 'salary.config.manage',
});

/**
 * 5 vai trò gốc. Nghiệp vụ dựa vào role_code của chúng (CUSTOMER tự tạo hồ sơ khách,
 * TECHNICIAN nhận việc, ADMIN cuối cùng được bảo vệ...), nên không xóa và không đổi mã được.
 */
// CUSTOMER = khách (app), TECHNICIAN = thợ (app), OFFICE_STAFF = nhân viên văn phòng, MANAGER = quản lý, ADMIN = quản trị (web).
export const SYSTEM_ROLE_CODES = Object.freeze(['CUSTOMER', 'TECHNICIAN', 'OFFICE_STAFF', 'MANAGER', 'ADMIN']);

/**
 * Ma trận quyền của ADMIN CHỈ người giữ role ADMIN mới sửa được (role khác dù có
 * role.permission.manage cũng không đụng được). ADMIN tự sửa quyền của mình thì vẫn bị luật
 * chống tự khóa cửa (SELF_LOCKOUT_PERMISSIONS) giữ lại đường vào màn hình phân quyền.
 */
export const LOCKED_PERMISSION_ROLE = 'ADMIN';

/** Quyền mở màn hình ma trận quyền - dùng cho luật chống tự khóa cửa. */
export const SELF_LOCKOUT_PERMISSION = PERMISSIONS.ROLE_PERMISSION_MANAGE;

/**
 * Bộ quyền tối thiểu để còn mở và lưu được màn hình phân quyền: xem danh sách role, xem danh
 * mục quyền, lưu ma trận. Sửa quyền của CHÍNH role mình thì không được gỡ quyền nào trong bộ này.
 */
export const SELF_LOCKOUT_PERMISSIONS = Object.freeze([
  // Xem danh sách vai trò.
  PERMISSIONS.ROLE_READ,
  // Xem danh mục quyền.
  PERMISSIONS.PERMISSION_READ,
  // Lưu ma trận quyền.
  PERMISSIONS.ROLE_PERMISSION_MANAGE,
]);

/**
 * Quyền "tự phục vụ" của app: chỉ cho phép thao tác trên dữ liệu CỦA CHÍNH MÌNH (đơn của mình,
 * việc được giao cho mình, hồ sơ của mình). Không phải quyền quản trị, nên không tính khi xét
 * "role này có thấp hơn người thao tác không" (xem roles/account-scope.js).
 */
export const SELF_SERVICE_PERMISSIONS = Object.freeze([
  // Xem / sửa hồ sơ cá nhân (mã ghi trực tiếp vì không có trong PERMISSIONS ở trên).
  'profile.read.own',
  'profile.update.own',
  // Quyền của app khách: đơn và sổ địa chỉ của chính mình.
  PERMISSIONS.REQUEST_READ_OWN,
  PERMISSIONS.REQUEST_CREATE_OWN,
  PERMISSIONS.ADDRESS_MANAGE_OWN,
  // Quyền của app thợ: việc được giao, cập nhật lượt sửa, gửi vị trí.
  PERMISSIONS.REQUEST_READ_ASSIGNED,
  PERMISSIONS.VISIT_UPDATE_ASSIGNED,
  PERMISSIONS.LOCATION_UPDATE_OWN,
  // Tải ảnh đơn lên; tự chấm công của mình.
  PERMISSIONS.ATTACHMENT_UPLOAD,
  PERMISSIONS.ATTENDANCE_CLOCK_OWN,
]);

// P: tên viết tắt của PERMISSIONS cho bảng ma trận bên dưới gọn hơn.
const P = PERMISSIONS;

/** Việc văn phòng với đơn (xem, thu tiền, nghiệm thu, hủy, hotline, biên bản, bàn giao tiền): 1 trong 2 quyền là đủ. */
export const OFFICE_WORK_PERMISSIONS = Object.freeze([P.REQUEST_READ_ALL, P.REQUEST_MANAGE]);
// STAFF: 4 vai trò nội bộ (mọi vai trò trừ khách hàng), dùng cho quyền "chỉ xem" dịch vụ / danh mục.
const STAFF = ['ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN'];

/**
 * permission_code -> các role được cấp mặc định.
 * Khớp bảng role_permission trên DB VPS ngày 17/11/2026 (nhóm đã chỉnh qua màn phân quyền).
 * Đổi quyền trên VPS thì sửa cả ở đây và database/seed.sql (PHẦN 2, mục 4) để DB dựng mới giống production.
 */
export const DEFAULT_GRANTS = Object.freeze({
  // Tài khoản: chỉ ADMIN xem / xóa mọi tài khoản; xem khách thêm MANAGER, OFFICE_STAFF; tạo khách hộ thêm MANAGER.
  [P.ACCOUNT_READ]: ['ADMIN'],
  [P.CUSTOMER_READ]: ['ADMIN', 'MANAGER', 'OFFICE_STAFF'],
  [P.CUSTOMER_CREATE]: ['ADMIN', 'MANAGER'],
  [P.ACCOUNT_DELETE]: ['ADMIN'],
  // Nhân sự: MANAGER chỉ được xem; tạo / sửa / gán vai trò / chức vụ chỉ ADMIN.
  [P.USER_READ_ALL]: ['ADMIN', 'MANAGER'],
  [P.USER_CREATE]: ['ADMIN'],
  [P.USER_UPDATE]: ['ADMIN'],
  [P.USER_MANAGE]: ['ADMIN'],
  [P.USER_ROLE_ASSIGN]: ['ADMIN'],
  [P.POSITION_MANAGE]: ['ADMIN'],
  // Vai trò, quyền, menu: ADMIN và MANAGER.
  [P.ROLE_READ]: ['ADMIN', 'MANAGER'],
  [P.PERMISSION_READ]: ['ADMIN', 'MANAGER'],
  [P.ROLE_MANAGE]: ['ADMIN', 'MANAGER'],
  [P.ROLE_PERMISSION_MANAGE]: ['ADMIN', 'MANAGER'],
  [P.MENU_MANAGE]: ['ADMIN', 'MANAGER'],
  // Dịch vụ / danh mục: sửa thì ADMIN, MANAGER; xem bản quản trị thì mọi nhân viên (STAFF).
  [P.SERVICE_MANAGE]: ['ADMIN', 'MANAGER'],
  [P.CATEGORY_MANAGE]: ['ADMIN', 'MANAGER'],
  [P.SERVICE_READ]: STAFF,
  [P.CATEGORY_READ]: STAFF,
  // Chuyên môn thợ: ADMIN, MANAGER.
  [P.SPECIALTY_READ]: ['ADMIN', 'MANAGER'],
  [P.SPECIALTY_MANAGE]: ['ADMIN', 'MANAGER'],
  // Quyền xem / đặt đơn của mình: khách hàng, và cả ADMIN, MANAGER, OFFICE_STAFF (không có thợ).
  [P.REQUEST_READ_OWN]: ['CUSTOMER', 'ADMIN', 'MANAGER', 'OFFICE_STAFF'],
  [P.REQUEST_CREATE_OWN]: ['CUSTOMER', 'ADMIN', 'MANAGER', 'OFFICE_STAFF'],
  // Sổ địa chỉ: chỉ khách hàng.
  [P.ADDRESS_MANAGE_OWN]: ['CUSTOMER'],
  // Xem việc được giao: thợ, kèm MANAGER và OFFICE_STAFF.
  [P.REQUEST_READ_ASSIGNED]: ['TECHNICIAN', 'MANAGER', 'OFFICE_STAFF'],
  // Cập nhật lượt sửa và gửi vị trí: chỉ thợ.
  [P.VISIT_UPDATE_ASSIGNED]: ['TECHNICIAN'],
  [P.LOCATION_UPDATE_OWN]: ['TECHNICIAN'],
  // Tải ảnh: khách và thợ (hai app).
  [P.ATTACHMENT_UPLOAD]: ['CUSTOMER', 'TECHNICIAN'],
  // ADMIN không có quyền nghiệp vụ đơn (RP3 4.4). request.manage: MANAGER (văn phòng + giao / đổi thợ);
  // request.read.all: OFFICE_STAFF (văn phòng, không điều phối).
  [P.REQUEST_MANAGE]: ['MANAGER'],
  [P.REQUEST_READ_ALL]: ['MANAGER', 'OFFICE_STAFF'],
  // Báo cáo vận hành: chỉ MANAGER.
  [P.REPORT_READ]: ['MANAGER'],
  // Tự chấm công: 3 vai trò nhân sự (ADMIN không chấm công).
  [P.ATTENDANCE_CLOCK_OWN]: ['MANAGER', 'OFFICE_STAFF', 'TECHNICIAN'],
  // Quản lý chấm công, vi phạm, cấu hình lương: ADMIN và MANAGER.
  [P.ATTENDANCE_READ_ALL]: ['ADMIN', 'MANAGER'],
  [P.ATTENDANCE_REVIEW]: ['ADMIN', 'MANAGER'],
  [P.ATTENDANCE_CONFIG_MANAGE]: ['ADMIN', 'MANAGER'],
  [P.ATTENDANCE_MANAGE]: ['ADMIN', 'MANAGER'],
  [P.VIOLATION_READ]: ['ADMIN', 'MANAGER'],
  [P.VIOLATION_MANAGE]: ['ADMIN', 'MANAGER'],
  [P.SALARY_CONFIG_READ]: ['ADMIN', 'MANAGER'],
  [P.SALARY_CONFIG_MANAGE]: ['ADMIN', 'MANAGER'],
});

/** Quyền mặc định của một role theo ma trận trên (đã sắp xếp). */
export function defaultPermissionsForRole(roleCode) {
  // Duyệt mọi cặp [mã quyền, danh sách role] trong ma trận.
  return Object.entries(DEFAULT_GRANTS)
    // Giữ các quyền mà danh sách role có chứa roleCode.
    .filter(([, roles]) => roles.includes(roleCode))
    // Chỉ lấy mã quyền.
    .map(([code]) => code)
    // Sắp theo bảng chữ cái để kết quả ổn định (dễ so sánh trong test).
    .sort();
}
