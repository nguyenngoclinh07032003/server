// File hằng số về vai trò (role) cho phần quản lý tài khoản trên web. Hiện chưa file nào import, giữ làm danh sách chuẩn.
// MANAGER chỉ được khóa/vô hiệu hóa (xóa mềm) tài khoản thuộc các vai trò thấp hơn; không đụng ADMIN/MANAGER.
// Object.freeze: khóa mảng lại, code nơi khác không thêm/bớt vai trò được (tránh vô tình nới quyền).
export const MANAGER_MANAGEABLE_ROLES = Object.freeze(['OFFICE_STAFF', 'TECHNICIAN', 'CUSTOMER']);
// Trạng thái xóa mềm MANAGER được đặt; mở khóa (ACTIVE) và xóa cứng chỉ ADMIN.
// LOCKED = tạm khóa đăng nhập; INACTIVE = ngừng sử dụng (dữ liệu vẫn giữ trong DB, không xóa hẳn).
export const SOFT_DELETE_STATUSES = Object.freeze(['LOCKED', 'INACTIVE']);
