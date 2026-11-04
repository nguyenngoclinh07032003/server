import { ormContext } from '../../db/orm-context.js';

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

// Đọc quyền trực tiếp từ DB để thay đổi role/quyền có hiệu lực ngay trên phiên hiện tại.
export function createPermissionRepository(context) {
  const { models, database, options } = ormContext(context);
  const { user_account: Account, role: Role, permission: Permission, role_permission: RolePermission } = models;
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
    async findRoleById(id) {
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
          isSystem: r.role_code === 'ADMIN',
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
          isSystem: r.role_code === 'ADMIN',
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
            isSystem: r.role_code === 'ADMIN',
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
          isSystem: r.role_code === 'ADMIN',
        }));
      }
    },
    async updateRolePermissions(roleId, permissionIds) {
      const numRoleId = Number(roleId);
      const role = await Role.findByPk(numRoleId, { ...options });
      if (!role) return null;

      const rawIds = Array.isArray(permissionIds) ? permissionIds : [];
      const uniqueIds = Array.from(
        new Set(rawIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)),
      );

      let validIds = [];
      if (uniqueIds.length > 0) {
        const found = await Permission.findAll({
          ...options,
          where: { permission_id: uniqueIds },
          attributes: ['permission_id'],
          raw: true,
        });
        validIds = found.map((p) => Number(p.permission_id));
      }

      await RolePermission.destroy({
        ...options,
        where: { role_id: numRoleId },
      });

      if (validIds.length > 0) {
        const rows = validIds.map((pId) => ({
          role_id: numRoleId,
          permission_id: pId,
        }));
        await RolePermission.bulkCreate(rows, { ...options });
      }

      return this.findRoleById(numRoleId);
    },
    async listAllPermissions() {
      const perms = await Permission.findAll({
        ...options,
        attributes: ['permission_id', 'permission_code', 'description'],
        order: [['permission_id', 'ASC']],
        raw: true,
      });
      return perms.map((p) => ({
        id: String(p.permission_id),
        permission_id: Number(p.permission_id),
        code: p.permission_code,
        permission_code: p.permission_code,
        name: p.description,
        description: p.description,
        module: inferModule(p.permission_code),
      }));
    },
  };
}
