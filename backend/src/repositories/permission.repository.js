import { ormContext } from './orm-context.js';

// Đọc quyền trực tiếp từ DB để thay đổi role/quyền có hiệu lực ngay trên phiên hiện tại.
export function createPermissionRepository(context) {
  const { models, options } = ormContext(context);
  const { user_account: Account, role: Role, permission: Permission } = models;
  async function permissionsFor(userId, permissionCode) {
    const account = await Account.findOne({ ...options, attributes: ['user_id'],
      where: { user_id: userId, account_status: 'ACTIVE' },
      include: [{ model: Role, as: 'role', attributes: ['role_id'], required: true,
        include: [{ model: Permission, as: 'permissions', attributes: ['permission_code'],
          through: { attributes: [] }, required: false,
          ...(permissionCode ? { where: { permission_code: permissionCode } } : {}) }] }] });
    return account?.role?.permissions.map(permission => permission.permission_code).sort() ?? [];
  }
  return {
    findPermissionsByUserId: userId => permissionsFor(userId),
    async hasPermission(userId, permissionCode) { return (await permissionsFor(userId, permissionCode)).length > 0; },
    listRoles() {
      return Role.findAll({ ...options, attributes: ['role_id', 'role_code', 'role_name', 'description'],
        order: [['role_id', 'ASC']], raw: true });
    },
  };
}
