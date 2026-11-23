import { ormContext } from '../../db/orm-context.js';
import { toPermission, toRole } from './role.mapper.js';

// Đọc quyền trực tiếp từ DB để thay đổi role/quyền có hiệu lực ngay trên phiên hiện tại.
export function createPermissionRepository(context) {
  const { models, database, options } = ormContext(context);
  const { user_account: Account, role: Role, permission: Permission } = models;
  const roleAttributes = ['role_id', 'role_code', 'role_name', 'description'];
  const permissionAttributes = ['permission_id', 'permission_code', 'description'];
  const includePermissions = {
    model: Permission, as: 'permissions', attributes: permissionAttributes, through: { attributes: [] }, required: false,
  };
  // Lấy mã quyền (đã sort) của user qua role; truyền permissionCode thì chỉ lọc đúng mã đó.
  // Lưu ý: tài khoản không ACTIVE hoặc không tồn tại trả mảng rỗng (không ném lỗi).
  async function permissionsFor(userId, permissionCode) {
    const account = await Account.findOne({
      ...options,
      attributes: ['user_id'],
      where: { user_id: userId, account_status: 'ACTIVE' },
      include: [
        {
          model: Role,
          as: 'role',
          attributes: ['role_id'],
          required: true,
          include: [
            {
              model: Permission,
              as: 'permissions',
              attributes: ['permission_code'],
              through: { attributes: [] },
              required: false,
              ...(permissionCode ? { where: { permission_code: permissionCode } } : {}),
            },
          ],
        },
      ],
    });
    return account?.role?.permissions.map((permission) => permission.permission_code).sort() ?? [];
  }
  return {
    // Toàn bộ mã quyền của user.
    findPermissionsByUserId: (userId) => permissionsFor(userId),
    // User có đúng mã quyền này không.
    async hasPermission(userId, permissionCode) {
      const result = await permissionsFor(userId, permissionCode);
      return result.length > 0;
    },
    // Danh sách vai trò (không kèm quyền), sắp theo role_id.
    listRoles() {
      return Role.findAll({
        ...options,
        attributes: ['role_id', 'role_code', 'role_name', 'description'],
        order: [['role_id', 'ASC']],
        raw: true,
      });
    },
    // Một vai trò kèm danh sách quyền và số tài khoản đang giữ vai trò; không có thì trả null.
    // Lỗi DB được ném ra (500/503) thay vì trả vai trò rỗng như thể không có quyền.
    async findRoleById(id) {
      const [role, userCount] = await Promise.all([
        Role.findOne({ ...options, where: { role_id: id }, attributes: roleAttributes, include: [includePermissions] }),
        Account.count({ ...options, where: { role_id: id } }),
      ]);
      return role ? toRole(role, userCount) : null;
    },
    // Mọi vai trò kèm quyền và số tài khoản (đếm bằng một truy vấn GROUP BY).
    async listRolesWithPermissions() {
      const [roles, userCounts] = await Promise.all([
        Role.findAll({ ...options, attributes: roleAttributes, include: [includePermissions], order: [['role_id', 'ASC']] }),
        Account.findAll({
          ...options,
          attributes: ['role_id', [database.fn('COUNT', database.col('user_id')), 'count']],
          group: ['role_id'],
          raw: true,
        }),
      ]);
      const countByRole = new Map(userCounts.map((row) => [String(row.role_id), Number(row.count)]));
      return roles.map((role) => toRole(role, countByRole.get(String(role.role_id)) ?? 0));
    },
    // Toàn bộ danh mục quyền, sắp theo permission_id.
    async listAllPermissions() {
      const permissions = await Permission.findAll({
        ...options,
        attributes: permissionAttributes,
        order: [['permission_id', 'ASC']],
        raw: true,
      });
      return permissions.map(toPermission);
    },
  };
}
