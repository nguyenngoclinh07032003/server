import { resolveImageUrl } from '../../shared/utils/media-url.js';

// Chỉ chọn các trường tài khoản công khai; không trả password_hash từ dữ liệu DB.
export function toPublicAccount(row) {
  if (!row) return null;
  return {
    user_id: row.user_id, username: row.username, email: row.email,
    account_status: row.account_status,
    role: { role_id: row.role_id, role_code: row.role_code, role_name: row.role_name },
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

// Một dòng bảng danh sách tài khoản (GET /admin/accounts): chỉ tên/SĐT từ hồ sơ, hồ sơ đầy đủ lấy ở API chi tiết.
export function toAccountListItem(row) {
  return {
    user_id: row.user_id, username: row.username, email: row.email,
    account_status: row.account_status,
    role: { role_id: row.role_id, role_code: row.role_code, role_name: row.role_name },
    full_name: row.full_name, phone: row.phone,
    last_login_at: row.last_login_at ?? null,
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

// Tài khoản trong API chi tiết của ADMIN: thêm thời điểm đăng nhập gần nhất.
export function toAdminAccount(row) {
  if (!row) return null;
  return { ...toPublicAccount(row), last_login_at: row.last_login_at ?? null };
}

// Chọn các trường hồ sơ được phép trả cho client.
export function toPublicProfile(row) {
  if (!row) return null;
  return {
    user_id: row.user_id, full_name: row.full_name, phone: row.phone, address: row.address,
    ava_storage_reference: row.ava_storage_reference,
    avatar_url: resolveImageUrl(row.ava_storage_reference),
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

// Chỉ trả danh tính đăng nhập tối thiểu; hồ sơ/email lấy qua API profile có Bearer hợp lệ.
export function toLoginAccount(row) {
  if (!row) return null;
  return { user_id: row.user_id, username: row.username, role: { role_code: row.role_code } };
}

// Ghép account + role + user_information; chỉ chọn dữ liệu hồ sơ được phép công khai cho chủ sở hữu.
export function toOwnProfile(record) {
  if (!record) return null;
  const { role, profile, ...account } = record.get({ plain: true });
  return { account: toPublicAccount({ ...account, user_id: String(account.user_id), role_id: String(account.role_id),
      role_code: role.role_code, role_name: role.role_name }),
    profile: toPublicProfile(profile) };
}
