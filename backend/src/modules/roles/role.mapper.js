// Nhóm quyền theo tiền tố mã quyền để FE hiển thị ma trận theo module nghiệp vụ.
function inferModule(code) {
  if (!code) return 'system_settings';
  if (code.startsWith('user.') || code.startsWith('profile.')) return 'user_management';
  if (code.startsWith('role.') || code.startsWith('permission.')) return 'role_permission';
  if (code.startsWith('request.') || code.startsWith('visit.')) return 'service_orders';
  if (
    code.startsWith('location.') ||
    code.startsWith('specialty.') ||
    code.startsWith('shift.') ||
    code.startsWith('schedule.')
  )
    return 'technicians';
  return 'system_settings';
}

// Giữ cả khóa camelCase và snake_case theo hợp đồng FE hiện tại.
export function toPermission(permission) {
  return {
    id: String(permission.permission_id),
    permission_id: Number(permission.permission_id),
    code: permission.permission_code,
    permission_code: permission.permission_code,
    name: permission.description,
    description: permission.description,
    module: inferModule(permission.permission_code),
  };
}

// Vai trò kèm danh sách quyền và số tài khoản đang thuộc vai trò.
export function toRole(role, userCount = 0) {
  const permissions = (role.permissions || []).map(toPermission);
  const permissionIds = permissions.map((permission) => permission.id);
  return {
    id: String(role.role_id),
    role_id: Number(role.role_id),
    code: role.role_code,
    role_code: role.role_code,
    name: role.role_name,
    role_name: role.role_name,
    description: role.description || '',
    permissionCount: permissions.length,
    permission_count: permissions.length,
    userCount: Number(userCount),
    user_count: Number(userCount),
    permissionIds,
    permission_ids: permissionIds,
    permissions,
    isSystem: role.role_code === 'ADMIN',
  };
}
