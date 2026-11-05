import { ormContext } from '../../db/orm-context.js';
import { toPermission, toRole } from './role.mapper.js';

// Đọc quyền trực tiếp từ DB để thay đổi role/quyền có hiệu lực ngay trên phiên hiện tại.
export function createPermissionRepository(context) {
  const { models, database, options } = ormContext(context);
  const { user_account: Account, role: Role, permission: Permission } = models;
<<<<<<< Updated upstream
=======
  const roleAttributes = ['role_id', 'role_code', 'role_name', 'description'];
  const permissionAttributes = ['permission_id', 'permission_code', 'description'];
  const includePermissions = {
    model: Permission, as: 'permissions', attributes: permissionAttributes, through: { attributes: [] }, required: false,
  };
>>>>>>> Stashed changes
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
    findPermissionsByUserId: (userId) => permissionsFor(userId),
    async hasPermission(userId, permissionCode) {
      const result = await permissionsFor(userId, permissionCode);
      return result.length > 0;
    },
    listRoles() {
      return Role.findAll({
        ...options,
        attributes: ['role_id', 'role_code', 'role_name', 'description'],
        order: [['role_id', 'ASC']],
        raw: true,
      });
    },
    // Lỗi DB được ném ra (500/503) thay vì trả vai trò rỗng như thể không có quyền.
    async findRoleById(id) {
<<<<<<< Updated upstream
      try {
        const [r, userCount] = await Promise.all([
          Role.findOne({
            ...options,
            where: { role_id: id },
            attributes: ['role_id', 'role_code', 'role_name', 'description'],
            include: [
              {
                model: Permission,
                as: 'permissions',
                attributes: ['permission_id', 'permission_code', 'description'],
                through: { attributes: [] },
                required: false,
              },
            ],
          }),
          Account.count({ ...options, where: { role_id: id } }).catch(() => 0),
        ]);
        if (!r) return null;
        const perms = (r.permissions || []).map((p) => ({
          id: String(p.permission_id),
          permission_id: Number(p.permission_id),
          code: p.permission_code,
          permission_code: p.permission_code,
          name: p.description,
          description: p.description,
          module: inferModule(p.permission_code),
        }));
        const permIds = perms.map((p) => String(p.permission_id));
        return {
          id: String(r.role_id),
          role_id: Number(r.role_id),
          code: r.role_code,
          role_code: r.role_code,
          name: r.role_name,
          role_name: r.role_name,
          description: r.description || '',
          permissionCount: perms.length,
          permission_count: perms.length,
          userCount: Number(userCount) || 0,
          user_count: Number(userCount) || 0,
          permissionIds: permIds,
          permission_ids: permIds,
          permissions: perms,
          isSystem: true,
        };
      } catch {
        const r = await Role.findByPk(id, { ...options, raw: true });
        if (!r) return null;
        return {
          id: String(r.role_id),
          role_id: Number(r.role_id),
          code: r.role_code,
          role_code: r.role_code,
          name: r.role_name,
          role_name: r.role_name,
          description: r.description || '',
          permissionCount: 0,
          permission_count: 0,
          userCount: 0,
          user_count: 0,
          permissionIds: [],
          permission_ids: [],
          permissions: [],
          isSystem: true,
        };
      }
    },
    async listRolesWithPermissions() {
      try {
        const [roles, userCounts] = await Promise.all([
          Role.findAll({
            ...options,
            attributes: ['role_id', 'role_code', 'role_name', 'description'],
            include: [
              {
                model: Permission,
                as: 'permissions',
                attributes: ['permission_id', 'permission_code', 'description'],
                through: { attributes: [] },
                required: false,
              },
            ],
            order: [['role_id', 'ASC']],
          }),
          Account.findAll({
            ...options,
            attributes: ['role_id', [database.fn('COUNT', database.col('user_id')), 'count']],
            group: ['role_id'],
            raw: true,
          }).catch(() => []),
        ]);

        const countMap = {};
        for (const uc of userCounts) {
          countMap[String(uc.role_id)] = parseInt(uc.count, 10) || 0;
        }

        return roles.map((r) => {
          const perms = (r.permissions || []).map((p) => ({
            id: String(p.permission_id),
            permission_id: Number(p.permission_id),
            code: p.permission_code,
            permission_code: p.permission_code,
            name: p.description,
            description: p.description,
            module: inferModule(p.permission_code),
          }));
          const permIds = perms.map((p) => String(p.permission_id));
          const usersInRole = countMap[String(r.role_id)] || 0;
          return {
            id: String(r.role_id),
            role_id: Number(r.role_id),
            code: r.role_code,
            role_code: r.role_code,
            name: r.role_name,
            role_name: r.role_name,
            description: r.description || '',
            permissionCount: perms.length,
            permission_count: perms.length,
            userCount: usersInRole,
            user_count: usersInRole,
            permissionIds: permIds,
            permission_ids: permIds,
            permissions: perms,
            isSystem: true,
          };
        });
      } catch {
        const roles = await this.listRoles();
        return roles.map((r) => ({
          id: String(r.role_id),
          role_id: Number(r.role_id),
          code: r.role_code,
          role_code: r.role_code,
          name: r.role_name,
          role_name: r.role_name,
          description: r.description || '',
          permissionCount: 0,
          permission_count: 0,
          userCount: 0,
          user_count: 0,
          permissionIds: [],
          permission_ids: [],
          permissions: [],
          isSystem: true,
        }));
      }
=======
      const [role, userCount] = await Promise.all([
        Role.findOne({ ...options, where: { role_id: id }, attributes: roleAttributes, include: [includePermissions] }),
        Account.count({ ...options, where: { role_id: id } }),
      ]);
      return role ? toRole(role, userCount) : null;
    },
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
>>>>>>> Stashed changes
    },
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
