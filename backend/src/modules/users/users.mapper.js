import { resolveImageUrl } from '../../shared/utils/media-url.js';

// Vai trò cho bộ lọc FE.
export function formatRole(role) {
  return { id: Number(role.role_id), name: role.role_code, description: role.role_name || role.description };
}

// Chức vụ kèm số nhân sự đảm nhiệm; tạo/sửa chức vụ trả userCount = 0 như trước.
// roleId/roleCode: role mà chức vụ thuộc về; null = chưa gắn, gán cho role nào cũng được.
export function formatPosition(position, userCount = 0) {
  return {
    id: Number(position.position_id),
    name: position.name,
    description: position.description,
    userCount,
    defaultSalary: position.default_salary ? String(position.default_salary) : null,
    roleId: position.role_id ? Number(position.role_id) : null,
    roleCode: position.role?.role_code ?? null,
  };
}

// Một dòng bảng danh sách nhân sự: chỉ tên/SĐT từ hồ sơ; hồ sơ đầy đủ (đã che theo vai trò) lấy ở GET /users/:id.
export function formatUserListItem(u) {
  const prof = u.profile || {};
  return {
    id: Number(u.user_id),
    username: u.username,
    email: u.email || '',
    fullName: prof.full_name || u.username,
    phone: prof.phone || null,
    employeeCode: u.employee_code || `NV${String(u.user_id).padStart(3, '0')}`,
    isActive: u.account_status === 'ACTIVE',
    lastLoginAt: u.last_login_at || null,
    createdAt: u.created_at,
    roles: u.role ? [{ id: Number(u.role.role_id), name: u.role.role_code, description: u.role.role_name }] : [],
  };
}

// Chỉ giữ 4 ký tự cuối, giống cách hiển thị số thẻ/tài khoản ngân hàng.
const mask = value => value ? '*'.repeat(Math.max(value.length - 4, 0)) + value.slice(-4) : null;

// Nguyên tắc cần-biết: chỉ ADMIN xem đủ; mọi role khác (MANAGER, role tự tạo có user.read.all...) không xem
// CCCD/ngân hàng của khách hàng và chỉ thấy 4 số cuối CCCD/số tài khoản của nhân sự.
// viewerRole bỏ trống = xem đủ (hồ sơ của chính mình).
export function formatUser(u, viewerRole) {
  const prof = u.profile || {};
  const limited = viewerRole !== undefined && viewerRole !== 'ADMIN';
  const hideSensitive = limited && u.role?.role_code === 'CUSTOMER';
  const shown = value => hideSensitive ? null : limited ? mask(value) : value || null;
  const pos = prof.position;
  const empCode = u.employee_code || `NV${String(u.user_id).padStart(3, '0')}`;
  return {
    id: Number(u.user_id),
    username: u.username,
    email: u.email || '',
    emailVerified: true,
    mustChangePassword: false,
    fullName: prof.full_name || u.username,
    employeeCode: empCode,
    department: prof.department || null,
    positionId: prof.position_id ? Number(prof.position_id) : null,
    position: pos ? {
      id: Number(pos.position_id),
      name: pos.name,
      description: pos.description,
      defaultSalary: pos.default_salary ? String(pos.default_salary) : null,
      roleId: pos.role_id ? Number(pos.role_id) : null,
    } : null,
    hireDate: prof.hire_date || null,
    employmentStatus: prof.employment_status || 'active',
    isActive: u.account_status === 'ACTIVE',
    lastLoginAt: u.last_login_at || null,
    createdAt: u.created_at,
    roles: u.role ? [{
      id: Number(u.role.role_id),
      name: u.role.role_code,
      description: u.role.role_name,
    }] : [],
    profile: {
      avatarUrl: resolveImageUrl(prof.ava_storage_reference),
      phone: prof.phone || null,
      address: prof.address || null,
      idCardNumber: shown(prof.id_card_number),
      dateOfBirth: prof.date_of_birth || null,
      bankAccount: shown(prof.bank_account),
      bankName: hideSensitive ? null : prof.bank_name || null,
    },
  };
}
