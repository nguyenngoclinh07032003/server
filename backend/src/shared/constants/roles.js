// MANAGER chỉ được khóa/vô hiệu hóa (xóa mềm) tài khoản thuộc các vai trò thấp hơn; không đụng ADMIN/MANAGER.
export const MANAGER_MANAGEABLE_ROLES = Object.freeze(['OFFICE_STAFF', 'TECHNICIAN', 'CUSTOMER']);
// Trạng thái xóa mềm MANAGER được đặt; mở khóa (ACTIVE) và xóa cứng chỉ ADMIN.
export const SOFT_DELETE_STATUSES = Object.freeze(['LOCKED', 'INACTIVE']);
