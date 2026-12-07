// Chuẩn hóa kết quả ORM về cấu trúc nội bộ mà service đang sử dụng.
export function toAccountRow(record) {
  if (!record) return null;
  const { role, profile, ...account } = typeof record.get === 'function' ? record.get({ plain: true }) : record;
  return { ...account, user_id: String(account.user_id), role_id: String(account.role_id),
    role_code: role.role_code, role_name: role.role_name,
    ...(profile !== undefined ? { full_name: profile?.full_name ?? null, phone: profile?.phone ?? null } : {}) };
}
