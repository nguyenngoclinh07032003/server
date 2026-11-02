export function formatUser(u) {
  const prof = u.profile || {};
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
      avatarUrl: prof.ava_storage_reference || null,
      phone: prof.phone || null,
      address: prof.address || null,
      idCardNumber: prof.id_card_number || null,
      dateOfBirth: prof.date_of_birth || null,
      bankAccount: prof.bank_account || null,
      bankName: prof.bank_name || null,
    },
  };
}
