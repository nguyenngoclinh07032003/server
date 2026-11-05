-- Cấp quyền quản lý tài khoản cho MANAGER để ma trận quyền khớp với API:
--   user.create      : tạo tài khoản (MANAGER chỉ tạo OFFICE_STAFF/TECHNICIAN/CUSTOMER)
--   user.role.assign : gán vai trò (chỉ trong OFFICE_STAFF/TECHNICIAN/CUSTOMER)
--   user.update      : khóa/vô hiệu hóa (xóa mềm) trong cùng phạm vi; mở khóa và xóa cứng vẫn chỉ ADMIN
-- Phạm vi role được kiểm tra ở tầng API. Chạy lại nhiều lần không lỗi (ON CONFLICT DO NOTHING).
BEGIN;

INSERT INTO hrmss.role_permission (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM hrmss.role r
JOIN hrmss.permission p ON p.permission_code IN ('user.create', 'user.role.assign', 'user.update')
WHERE r.role_code = 'MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
