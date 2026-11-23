import { ormContext } from '../../db/orm-context.js';
import { logger } from '../../shared/utils/logger.js';

const log = logger.child('MenuRepository');

const MENU_TYPES = ['item', 'heading', 'separator'];

const MENU_COLUMNS = [
  'menu_id', 'menu_key', 'parent_id', 'type', 'title', 'path', 'icon', 'badge', 'badge_variant',
  'permission_id', 'sort_order', 'is_active', 'is_external', 'is_collapse', 'collapse_title', 'expand_title',
];

// Khóa camelCase trong patch -> tên cột DB khi ghi; chỉ những khóa có mặt trong patch mới được ghi.
const WRITABLE = {
  parentId: 'parent_id', type: 'type', title: 'title', path: 'path', icon: 'icon', badge: 'badge',
  badgeVariant: 'badge_variant', permissionId: 'permission_id', sortOrder: 'sort_order', isActive: 'is_active',
  isExternal: 'is_external', isCollapse: 'is_collapse', collapseTitle: 'collapse_title', expandTitle: 'expand_title',
};

/**
 * Đọc/ghi bảng hrmss.menu.
 *
 * Hai nhóm phương thức, cùng một bảng nhưng cho hai màn hình khác hẳn nhau:
 *   findActive()                 sidebar: chỉ dòng đang bật, bỏ dòng có cha đang tắt,
 *                                bỏ dòng trỏ vào permission không còn tồn tại
 *   findAllAdmin() + phần ghi    trang /settings/menus: MỌI dòng, kể cả dòng tắt và dòng hỏng -
 *                                đó chính là những dòng người ta vào đây để sửa
 *
 * Bảng vài chục dòng: đọc cả bảng rồi lọc trong JS để chỉ có MỘT chỗ dịch cột sang object.
 */
export function createMenuRepository(context) {
  const { models, options } = ormContext(context);
  const { menu: Menu, permission: Permission } = models;

  // Chuẩn hóa cột type; giá trị lạ thì đọc như 'item' và ghi cảnh báo.
  function toType(value, key) {
    if (MENU_TYPES.includes(value)) return value;
    // CHECK constraint đã chặn; nhánh này chỉ phòng khi constraint bị gỡ. Một dòng hỏng
    // không được làm trắng cả sidebar.
    log.warn(`Menu ${key} has unknown type '${value}', read as item`);
    return 'item';
  }

  // Đọc mọi dòng menu (kể cả dòng tắt) thành object camelCase, kèm mã quyền tra từ permission_id.
  // Lưu ý: permission_id trỏ vào quyền không còn thì permission = null (dòng hỏng), không ném lỗi.
  async function findAllAdmin() {
    const [rows, permissions] = await Promise.all([
      Menu.findAll({ ...options, attributes: MENU_COLUMNS, order: [['sort_order', 'ASC'], ['menu_id', 'ASC']], raw: true }),
      Permission.findAll({ ...options, attributes: ['permission_id', 'permission_code'], raw: true }),
    ]);
    const codeById = new Map(permissions.map((p) => [String(p.permission_id), p.permission_code]));
    return rows.map((row) => {
      const permissionId = row.permission_id === null ? null : String(row.permission_id);
      const permission = permissionId === null ? null : (codeById.get(permissionId) ?? null);
      if (permissionId !== null && permission === null)
        log.warn(`Menu ${row.menu_key} points at unknown permission ${permissionId}`);
      return {
        id: String(row.menu_id),
        key: row.menu_key,
        parentId: row.parent_id === null ? null : String(row.parent_id),
        type: toType(row.type, row.menu_key),
        title: row.title,
        path: row.path,
        icon: row.icon,
        badge: row.badge,
        badgeVariant: row.badge_variant,
        permissionId,
        permission,
        sortOrder: Number(row.sort_order),
        isActive: row.is_active,
        isExternal: row.is_external,
        isCollapse: row.is_collapse,
        collapseTitle: row.collapse_title,
        expandTitle: row.expand_title,
      };
    });
  }

  return {
    findAllAdmin,

    // Các dòng cho sidebar: đang bật, cha (nếu có) cũng đang bật, quyền gắn kèm còn tồn tại; thêm parentKey.
    async findActive() {
      const active = (await findAllAdmin()).filter((row) => row.isActive);
      const keyById = new Map(active.map((row) => [row.id, row.key]));
      const result = [];
      for (const row of active) {
        // Cha tồn tại nhưng đang tắt: không có trong `active`. Không bỏ qua bước này thì con
        // bị đẩy lên cấp 1 - tắt cha lại làm con rải khắp sidebar thay vì ẩn theo.
        const parentKey = row.parentId === null ? null : keyById.get(row.parentId);
        if (parentKey === undefined) continue;
        // permission_id trỏ vào quyền không còn: null ở đây nghĩa là "ai cũng thấy", nên PHẢI
        // bỏ dòng, không được hiểu nhầm dòng hỏng thành dòng công khai.
        if (row.permissionId !== null && row.permission === null) continue;
        result.push({ ...row, parentKey });
      }
      return result;
    },

    // Một dòng menu theo id (đọc cả bảng rồi tìm); không có thì null.
    async findAdminById(menuId) {
      return (await findAllAdmin()).find((row) => row.id === String(menuId)) ?? null;
    },

    // Danh mục quyền cho ô chọn quyền trên trang Quản lý menu, sắp theo mã.
    async findPermissions() {
      const rows = await Permission.findAll({
        ...options, attributes: ['permission_id', 'permission_code', 'description'],
        order: [['permission_code', 'ASC']], raw: true,
      });
      return rows.map((row) => ({ id: String(row.permission_id), code: row.permission_code, description: row.description }));
    },

    // Thêm một dòng menu (ghi created_by/updated_by = người thao tác), trả menu_id dạng chuỗi.
    async createMenu(input) {
      const created = await Menu.create({
        menu_key: input.key,
        parent_id: input.parentId,
        type: input.type,
        title: input.title,
        path: input.path,
        icon: input.icon,
        badge: input.badge,
        badge_variant: input.badgeVariant,
        permission_id: input.permissionId,
        sort_order: input.sortOrder,
        is_active: input.isActive,
        is_external: input.isExternal,
        is_collapse: input.isCollapse,
        collapse_title: input.collapseTitle,
        expand_title: input.expandTitle,
        created_by: input.actorId,
        updated_by: input.actorId,
      }, { ...options, returning: ['menu_id'] });
      return String(created.menu_id);
    },

    // undefined = không đụng tới; null = xóa giá trị. Không bao giờ biến undefined thành null.
    async updateMenu(menuId, patch, actorId) {
      const data = { updated_by: actorId };
      for (const [key, column] of Object.entries(WRITABLE)) {
        if (patch[key] !== undefined) data[column] = patch[key];
      }
      await Menu.update(data, { ...options, where: { menu_id: menuId }, fields: Object.keys(data) });
    },

    // Còn con thì FK (ON DELETE RESTRICT) chặn; service dịch lỗi. Cố ý không xóa đệ quy.
    deleteMenu(menuId) {
      return Menu.destroy({ ...options, where: { menu_id: menuId } });
    },

    // Khóa cả cây menu (advisory lock, nhả khi transaction kết thúc): tạo / đổi cha / kéo thả chạy lần lượt,
    // nên kiểm tra vòng lặp và độ sâu luôn chạy trên dữ liệu mới nhất.
    async lockTree() {
      if (!options.transaction) throw new TypeError('Transaction required for advisory lock');
      await Menu.sequelize.query("SELECT pg_advisory_xact_lock(hashtextextended('hrmss:menu-tree', 0))", { ...options });
    },

    // Tuần tự trong MỘT transaction: bắn song song chỉ đổi thứ tự khóa dòng và dễ tự deadlock.
    async reorder(items, actorId) {
      for (const item of items) {
        await Menu.update(
          { parent_id: item.parentId, sort_order: item.sortOrder, updated_by: actorId },
          { ...options, where: { menu_id: item.id }, fields: ['parent_id', 'sort_order', 'updated_by'] },
        );
      }
    },
  };
}
