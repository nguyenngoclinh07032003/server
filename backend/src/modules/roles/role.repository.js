import { Op, Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

const ROLE_FIELDS = ['role_id', 'role_code', 'role_name', 'description', 'is_internal'];

// Ghi vai trò và ma trận quyền; mọi truy vấn đều tham số hóa qua Sequelize.
export function createRoleRepository(context) {
  const { models, options } = ormContext(context);
  const { role: Role, permission: Permission, role_permission: RolePermission, user_account: Account } = models;

  return {
    // Đọc một dòng role (không kèm quyền); forUpdate = true thì khóa dòng (SELECT ... FOR UPDATE), cần transaction.
    findRoleById(roleId, { forUpdate = false } = {}) {
      return Role.findOne({
        ...options,
        where: { role_id: roleId },
        attributes: ROLE_FIELDS,
        ...(forUpdate ? { lock: Transaction.LOCK.UPDATE } : {}),
        raw: true,
      });
    },

    // Tìm role theo role_code; không có thì null.
    findRoleByCode(roleCode) {
      return Role.findOne({ ...options, where: { role_code: roleCode }, attributes: ROLE_FIELDS, raw: true });
    },

    // Thêm role mới (luôn is_internal = true), trả role_id dạng chuỗi.
    async insertRole({ roleCode, roleName, description }) {
      const role = await Role.create(
        { role_code: roleCode, role_name: roleName, description, is_internal: true },
        { ...options, fields: ['role_code', 'role_name', 'description', 'is_internal'] },
      );
      return String(role.role_id);
    },

    // Chỉ ghi các cột có mặt trong patch; role_code không bao giờ được sửa.
    async updateRole(roleId, { roleName, description }) {
      const data = {};
      if (roleName !== undefined) data.role_name = roleName;
      if (description !== undefined) data.description = description;
      await Role.update(data, { ...options, where: { role_id: roleId }, fields: Object.keys(data) });
    },

    // Xóa dòng role, trả số dòng đã xóa.
    deleteRole(roleId) {
      return Role.destroy({ ...options, where: { role_id: roleId } });
    },

    // Đếm tài khoản đang giữ role (mọi trạng thái).
    countUsers(roleId) {
      return Account.count({ ...options, where: { role_id: roleId } });
    },

    // Trong các id truyền vào, trả những id quyền có thật (dạng chuỗi).
    async findExistingPermissionIds(permissionIds) {
      if (permissionIds.length === 0) return [];
      const rows = await Permission.findAll({
        ...options,
        where: { permission_id: { [Op.in]: permissionIds } },
        attributes: ['permission_id'],
        raw: true,
      });
      return rows.map((row) => String(row.permission_id));
    },

    // Đổi danh sách permission_id sang permission_code.
    async findPermissionCodesByIds(permissionIds) {
      if (permissionIds.length === 0) return [];
      const rows = await Permission.findAll({
        ...options,
        where: { permission_id: { [Op.in]: permissionIds } },
        attributes: ['permission_code'],
        raw: true,
      });
      return rows.map((row) => row.permission_code);
    },

    /** Mã quyền hiện tại của một role, đọc thẳng DB - nguồn cho cache AccessControl. */
    async findPermissionCodesByRoleCode(roleCode) {
      const rows = await Permission.findAll({
        ...options,
        attributes: ['permission_code'],
        include: [{
          model: Role,
          as: 'roles',
          attributes: [],
          where: { role_code: roleCode },
          through: { attributes: [] },
          required: true,
        }],
        raw: true,
      });
      return rows.map((row) => row.permission_code).sort();
    },

    /** Thay TOÀN BỘ quyền của role: xóa dòng thừa, thêm dòng thiếu (không đụng dòng giữ nguyên). */
    async replacePermissions(roleId, permissionIds) {
      const current = await RolePermission.findAll({
        ...options, where: { role_id: roleId }, attributes: ['permission_id'], raw: true,
      });
      const currentIds = new Set(current.map((row) => String(row.permission_id)));
      const wanted = new Set(permissionIds.map(String));
      const toRemove = [...currentIds].filter((id) => !wanted.has(id));
      const toAdd = [...wanted].filter((id) => !currentIds.has(id));
      if (toRemove.length > 0) {
        await RolePermission.destroy({ ...options, where: { role_id: roleId, permission_id: { [Op.in]: toRemove } } });
      }
      if (toAdd.length > 0) {
        await RolePermission.bulkCreate(
          toAdd.map((permissionId) => ({ role_id: roleId, permission_id: permissionId })),
          { ...options, fields: ['role_id', 'permission_id'] },
        );
      }
      return { added: toAdd.length, removed: toRemove.length };
    },
  };
}
