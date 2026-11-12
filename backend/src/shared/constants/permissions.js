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

export const PERMISSIONS = Object.freeze({
  // Tài khoản (/admin/accounts, /users)
  ACCOUNT_READ: 'account.read',
  // Chỉ xem tài khoản KHÁCH HÀNG qua /admin/accounts (không thấy nhân viên, ADMIN).
  CUSTOMER_READ: 'customer.read',
  // Tạo tài khoản KHÁCH HÀNG hộ khách (POST /admin/accounts/customers).
  CUSTOMER_CREATE: 'customer.create',
  ACCOUNT_DELETE: 'account.delete',
  USER_READ_ALL: 'user.read.all',
  USER_CREATE: 'user.create',
  USER_UPDATE: 'user.update',
  USER_MANAGE: 'user.manage',
  USER_ROLE_ASSIGN: 'user.role.assign',
  POSITION_MANAGE: 'position.manage',
  // Vai trò, quyền, menu
  ROLE_READ: 'role.read',
  PERMISSION_READ: 'permission.read',
  ROLE_MANAGE: 'role.manage',
  ROLE_PERMISSION_MANAGE: 'role.permission.manage',
  MENU_MANAGE: 'menu.manage',
  // Danh mục dịch vụ, chuyên môn thợ
  SERVICE_MANAGE: 'service.manage',
  CATEGORY_MANAGE: 'category.manage',
  // Chỉ xem dịch vụ / danh mục bản quản trị (gồm mục đã ẩn); không tạo/sửa/bật tắt.
  SERVICE_READ: 'service.read',
  CATEGORY_READ: 'category.read',
  SPECIALTY_READ: 'specialty.read',
  SPECIALTY_MANAGE: 'specialty.manage',
  // App khách hàng
  REQUEST_READ_OWN: 'request.read.own',
  REQUEST_CREATE_OWN: 'request.create.own',
  ADDRESS_MANAGE_OWN: 'address.manage.own',
  // App kỹ thuật viên
  REQUEST_READ_ASSIGNED: 'request.read.assigned',
  VISIT_UPDATE_ASSIGNED: 'visit.update.assigned',
  LOCATION_UPDATE_OWN: 'location.update.own',
  // Ảnh hiện trường / ảnh đơn (khách + thợ)
  ATTACHMENT_UPLOAD: 'attachment.upload',
  // Văn phòng: nghiệm thu đơn, thẩm định bảo hành (/office/requests). Mã có sẵn trong seed gốc.
  REQUEST_MANAGE: 'request.manage',
});

/** Mô tả cho các mã quyền thêm vào bảng hrmss.permission ở database/seed.sql (phần "Quyền RBAC"). */
export const NEW_PERMISSION_DESCRIPTIONS = Object.freeze({
  'account.read': 'Read internal account list and detail (/admin/accounts)',
  'account.delete': 'Hard delete accounts',
  'user.manage': 'Edit accounts, change status, reset passwords (/users)',
  'position.manage': 'Manage job positions',
  'role.manage': 'Create, rename and delete roles',
  'menu.manage': 'Manage the dynamic sidebar menu',
  'service.manage': 'Manage services',
  'category.manage': 'Manage service categories',
  'specialty.read': 'List technicians matching a service',
  'address.manage.own': 'Manage own service addresses',
  'attachment.upload': 'Upload and view own request/job photos',
});

/**
 * 5 vai trò gốc. Nghiệp vụ dựa vào role_code của chúng (CUSTOMER tự tạo hồ sơ khách,
 * TECHNICIAN nhận việc, ADMIN cuối cùng được bảo vệ...), nên không xóa và không đổi mã được.
 */
export const SYSTEM_ROLE_CODES = Object.freeze(['CUSTOMER', 'TECHNICIAN', 'OFFICE_STAFF', 'MANAGER', 'ADMIN']);

/**
 * Ma trận quyền của ADMIN không sửa được qua API: ADMIN là chỗ dựa cuối cùng để vào lại
 * màn hình phân quyền khi cấu hình sai. Muốn đổi thì đổi bằng migration SQL, có chủ đích.
 */
export const LOCKED_PERMISSION_ROLE = 'ADMIN';

/** Quyền mở màn hình ma trận quyền - dùng cho luật chống tự khóa cửa. */
export const SELF_LOCKOUT_PERMISSION = PERMISSIONS.ROLE_PERMISSION_MANAGE;

/**
 * Quyền "tự phục vụ" của app: chỉ cho phép thao tác trên dữ liệu CỦA CHÍNH MÌNH (đơn của mình,
 * việc được giao cho mình, hồ sơ của mình). Không phải quyền quản trị, nên không tính khi xét
 * "role này có thấp hơn người thao tác không" (xem roles/account-scope.js).
 */
export const SELF_SERVICE_PERMISSIONS = Object.freeze([
  'profile.read.own',
  'profile.update.own',
  PERMISSIONS.REQUEST_READ_OWN,
  PERMISSIONS.REQUEST_CREATE_OWN,
  PERMISSIONS.ADDRESS_MANAGE_OWN,
  PERMISSIONS.REQUEST_READ_ASSIGNED,
  PERMISSIONS.VISIT_UPDATE_ASSIGNED,
  PERMISSIONS.LOCATION_UPDATE_OWN,
  PERMISSIONS.ATTACHMENT_UPLOAD,
]);

const P = PERMISSIONS;
const STAFF = ['ADMIN', 'MANAGER', 'OFFICE_STAFF', 'TECHNICIAN'];

/** permission_code -> các role được cấp mặc định. */
export const DEFAULT_GRANTS = Object.freeze({
  [P.ACCOUNT_READ]: ['ADMIN'],
  [P.CUSTOMER_READ]: ['ADMIN', 'MANAGER', 'OFFICE_STAFF'],
  [P.CUSTOMER_CREATE]: ['ADMIN', 'MANAGER', 'OFFICE_STAFF'],
  [P.ACCOUNT_DELETE]: ['ADMIN'],
  [P.USER_READ_ALL]: ['ADMIN', 'MANAGER'],
  [P.USER_CREATE]: ['ADMIN', 'MANAGER'],
  [P.USER_UPDATE]: ['ADMIN', 'MANAGER'],
  [P.USER_MANAGE]: ['ADMIN'],
  [P.USER_ROLE_ASSIGN]: ['ADMIN', 'MANAGER'],
  [P.POSITION_MANAGE]: ['ADMIN'],
  [P.ROLE_READ]: STAFF,
  [P.PERMISSION_READ]: STAFF,
  [P.ROLE_MANAGE]: ['ADMIN'],
  [P.ROLE_PERMISSION_MANAGE]: ['ADMIN'],
  [P.MENU_MANAGE]: ['ADMIN'],
  [P.SERVICE_MANAGE]: ['ADMIN', 'MANAGER'],
  [P.CATEGORY_MANAGE]: ['ADMIN', 'MANAGER'],
  [P.SERVICE_READ]: STAFF,
  [P.CATEGORY_READ]: STAFF,
  [P.SPECIALTY_READ]: ['ADMIN', 'MANAGER', 'OFFICE_STAFF'],
  [P.SPECIALTY_MANAGE]: ['ADMIN'],
  [P.REQUEST_READ_OWN]: ['CUSTOMER', 'ADMIN'],
  [P.REQUEST_CREATE_OWN]: ['CUSTOMER', 'ADMIN'],
  [P.ADDRESS_MANAGE_OWN]: ['CUSTOMER'],
  [P.REQUEST_READ_ASSIGNED]: ['TECHNICIAN'],
  [P.VISIT_UPDATE_ASSIGNED]: ['TECHNICIAN'],
  [P.LOCATION_UPDATE_OWN]: ['TECHNICIAN'],
  [P.ATTACHMENT_UPLOAD]: ['CUSTOMER', 'TECHNICIAN'],
  [P.REQUEST_MANAGE]: ['ADMIN', 'MANAGER', 'OFFICE_STAFF'],
});

/** Quyền mặc định của một role theo ma trận trên (đã sắp xếp). */
export function defaultPermissionsForRole(roleCode) {
  return Object.entries(DEFAULT_GRANTS)
    .filter(([, roles]) => roles.includes(roleCode))
    .map(([code]) => code)
    .sort();
}
