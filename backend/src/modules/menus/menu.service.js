import { createMenuRepository } from './menu.repository.js';
import { toMenuNode } from './menu.mapper.js';
import {
  MENU_MAX_DEPTH,
  createMenuSchema,
  reorderMenuSchema,
  updateMenuSchema,
} from './menu.validator.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { logger } from '../../shared/utils/logger.js';
import { pagePermission } from './menu.policy.js';

const log = logger.child('MenuService');

/** Bước nhảy sort_order mặc định: chèn vào giữa sau này chỉ cần một số ở khoảng trống. */
const SORT_STEP = 10;
const SMALLINT_MAX = 32767;
/** Id giả cho dòng chưa tồn tại, chỉ sống trong lúc kiểm tra cây. */
const PENDING_ID = '-1';

const rule = (code, message) => new AppError(422, code, message);
// Mã/câu lỗi 404 khi không có mục menu.
const MENU_NOT_FOUND = ['MENU_NOT_FOUND', 'Menu item not found.'];

/**
 * Menu: cây cho sidebar, và toàn bộ phần sửa menu (trang /settings/menus).
 *
 * File này có HAI nửa:
 *   forUser()                 sidebar. Ai đăng nhập cũng gọi được, mỗi người nhận một cây khác.
 *   tree() và phần ghi        trang quản trị, route gác bằng menu.manage.
 *
 * MENU KHÔNG PHẢI BẢO MẬT. Ẩn một mục chỉ ẩn cái link; thứ thật sự chặn là requirePermission
 * trên từng endpoint. Vì vậy sửa menu không bao giờ được gọi là "cấp quyền".
 *
 * Ba loại ràng buộc khi ghi, ba chỗ kiểm khác nhau, cố ý:
 *   hình dạng từng dòng   assertShape(): 422 kèm mã riêng từng luật để FE tô đúng ô. DB có
 *                         CHECK y hệt, nhưng CHECK chỉ ra 23514 với câu chung chung.
 *   cấu trúc cây          assertTree(): DB chỉ chặn được "tự làm cha mình"; vòng A->B->C->A
 *                         thì DB không thấy, và cả nhánh biến mất khỏi sidebar.
 *   khóa ngoại / trùng    để DB ném rồi dịch ở translateWrite(): kiểm trước bằng SELECT là
 *                         tự tạo cửa sổ đua giữa lúc kiểm và lúc ghi.
 */
export function createMenuService({ repository = createMenuRepository, transaction = withTransaction } = {}) {
  const base = createBaseService({ transaction, repository });
  // Kiểm tra và trả về ID mục menu từ params (400 nếu sai).
  const parseMenuId = (id) => base.parseIds({ id }, 'Invalid menu ID.').id;

  // ===================================================== CÂY CHO SIDEBAR

  // Cây sidebar của một người, lọc theo danh sách mã quyền họ đang có.
  async function forUser(permissions) {
    const rows = await base.repository().findActive();
    return buildLevel(null, rows, new Set(permissions));
  }

  // Dựng đệ quy một tầng menu (các con của parentKey): sắp theo sort_order rồi key, bỏ mục không đủ quyền.
  // Lưu ý: trang có trong PAGE_PERMISSIONS thì dùng quyền ở đó, bỏ qua quyền lưu trong DB.
  function buildLevel(parentKey, rows, granted) {
    const siblings = rows
      .filter((row) => row.parentKey === parentKey)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key));

    const visible = [];
    for (const row of siblings) {
      if (row.type !== 'item') {
        // Heading/separator không mang quyền riêng; giữ hay bỏ tùy những gì còn lại quanh nó.
        visible.push({ row, node: toMenuNode(row, []) });
        continue;
      }
      // Cha bị từ chối kéo theo cả nhánh, kể cả con mà người dùng có quyền - quyền trên
      // mục cha sinh ra để làm đúng việc đó.
      // Trang đã biết (menu.policy.js): ẩn/hiện theo đúng quyền API của trang, không theo quyền lưu trong DB,
      // để không còn cảnh "thấy menu nhưng bấm vào 403".
      const required = pagePermission(row.path) ?? row.permission;
      const allowed = required === null || (Array.isArray(required) ? required.some((c) => granted.has(c)) : granted.has(required));
      if (!allowed) continue;
      const children = buildLevel(row.key, rows, granted);
      // Mục cha không có path và không còn con nào: một dropdown mở ra khoảng trống.
      if (row.path === null && children.length === 0) continue;
      visible.push({ row, node: toMenuNode(row, children) });
    }
    return dropOrphanMarkers(visible).map((entry) => entry.node);
  }

  /**
   * Bỏ heading/separator không còn đánh dấu gì: role mất hết mục dưới một heading sẽ thấy
   * heading lơ lửng trên khoảng trống, và separator mắc kẹt ở chỗ nhóm cũ.
   *   heading    giữ nếu có item đứng sau trước heading kế tiếp
   *   separator  giữ nếu mục còn lại ngay trước nó là item (bỏ separator đầu, đôi, cuối)
   */
  function dropOrphanMarkers(entries) {
    const headed = entries.filter((entry, index) => entry.row.type !== 'heading' || hasItemAfter(entries, index));
    const result = [];
    for (const entry of headed) {
      if (entry.row.type === 'separator' && result.at(-1)?.row.type !== 'item') continue;
      result.push(entry);
    }
    while (result.length > 0 && result.at(-1).row.type !== 'item') result.pop();
    return result;
  }

  // Sau vị trí index có item nào trước khi gặp heading kế tiếp không.
  function hasItemAfter(entries, index) {
    for (let cursor = index + 1; cursor < entries.length; cursor += 1) {
      const { type } = entries[cursor].row;
      if (type === 'heading') return false;
      if (type === 'item') return true;
    }
    return false;
  }

  // ============================================ TRANG QUẢN LÝ MENU - ĐỌC

  /**
   * Cả cây, kể cả mục tắt, KHÔNG lọc theo quyền người xem: admin phải thấy được mục gắn
   * quyền mà chính họ không có, nếu không mục gắn nhầm quyền sẽ tàng hình với đúng người sửa.
   * Cố ý không dùng chung với buildLevel(): màn hình này phải trả ĐÚNG những gì có trong bảng.
   */
  function buildAdminTree(rows) {
    const nodeById = new Map(rows.map((row) => [row.id, { ...row, children: [] }]));
    const roots = [];
    for (const row of rows) {
      const node = nodeById.get(row.id);
      const parent = row.parentId === null ? undefined : nodeById.get(row.parentId);
      if (row.parentId !== null && parent === undefined) {
        // Chỉ xảy ra nếu ai đó sửa dữ liệu vòng qua FK. Đẩy lên cấp 1: thấy nó sai còn hơn không thấy.
        log.warn(`Menu ${row.key} has missing parent ${row.parentId}, shown at top level`);
      }
      (parent ? parent.children : roots).push(node);
    }
    return roots;
  }

  // Một dòng menu theo id (id đã parse); không có thì 404.
  async function getById(id) {
    return base.orNotFound(await base.repository().findAdminById(id), ...MENU_NOT_FOUND);
  }

  // ===================================================== KIỂM TRA TRƯỚC KHI GHI

  /** Bốn luật hình dạng, khớp từng cái với CHECK trong DB. */
  function assertShape({ type, title, path, isExternal, isCollapse }) {
    if (type !== 'separator' && title === null)
      throw rule('MENU_ITEM_NEEDS_TITLE', 'Menu items and headings must have a title.');
    if (type !== 'item' && path !== null)
      throw rule('MENU_NONITEM_HAS_PATH', 'Headings and separators must not have a path.');
    if (isCollapse && path !== null)
      throw rule('MENU_COLLAPSE_HAS_PATH', 'A "See more" item only groups child items and must not have a path.');
    if (isExternal && path === null)
      throw rule('MENU_EXTERNAL_NEEDS_PATH', 'External links must have a full URL (https://...).');
  }

  /**
   * Áp các thay đổi cha-con lên một bản sao rồi kiểm CẢ cây: bắt vòng lặp (kéo A vào dưới B
   * trong khi B đang nằm dưới A - cả nhánh mất khỏi sidebar mà không có lỗi nào) và quá sâu.
   */
  function assertTree(rows, changes) {
    const parentById = new Map(rows.map((row) => [row.id, row.parentId]));
    for (const change of changes) parentById.set(change.id, change.parentId);

    for (const [id] of parentById) {
      const seen = new Set([id]);
      let depth = 1;
      let cursor = parentById.get(id) ?? null;
      while (cursor !== null) {
        if (seen.has(cursor))
          throw rule('MENU_CYCLE', 'Cannot move: this item would be placed inside itself (or one of its children).');
        if (!parentById.has(cursor)) throw new AppError(404, 'MENU_PARENT_NOT_FOUND', 'Parent item not found.');
        seen.add(cursor);
        depth += 1;
        if (depth > MENU_MAX_DEPTH)
          throw rule('MENU_TOO_DEEP', `Menus can only be nested ${MENU_MAX_DEPTH} levels deep.`);
        cursor = parentById.get(cursor) ?? null;
      }
    }
  }

  // sort_order mặc định cho mục mới: lớn nhất trong cùng cha + 10 (chặn ở giới hạn SMALLINT).
  function nextSortOrder(rows, parentId) {
    const siblings = rows.filter((row) => row.parentId === parentId);
    if (siblings.length === 0) return SORT_STEP;
    return Math.min(Math.max(...siblings.map((row) => row.sortOrder)) + SORT_STEP, SMALLINT_MAX);
  }

  // Dịch lỗi ràng buộc DB (trùng 23505, khóa ngoại 23503, CHECK 23514) sang 409/422; lỗi khác giữ nguyên.
  function translateWrite(error) {
    const state = error?.parent?.code ?? error?.original?.code;
    if (error?.name === 'SequelizeUniqueConstraintError' || state === '23505') {
      // Chỉ menu_key và path là UNIQUE; KHÔNG trả tên constraint/cột thật ra ngoài.
      return new AppError(409, 'MENU_DUPLICATE', 'menu_key or path is already used by another item.');
    }
    if (error?.name === 'SequelizeForeignKeyConstraintError' || state === '23503')
      return new AppError(422, 'MENU_REFERENCE_INVALID', 'The selected parent item or permission does not exist.');
    if (state === '23514') return rule('MENU_RULE_VIOLATION', 'Menu data violates a constraint.');
    return error;
  }

  // Chạy thao tác ghi, lỗi DB thì dịch qua translateWrite.
  async function tryWrite(work) {
    try {
      return await work();
    } catch (error) {
      throw translateWrite(error);
    }
  }

  // Đọc cây, kiểm tra và ghi trong CÙNG transaction có khóa cây: hai thao tác đổi cha cùng lúc
  // (A vào dưới B, B vào dưới A) không cùng lọt qua kiểm tra vòng lặp / độ sâu.
  const withTreeLock = (work) => tryWrite(() => base.inTransaction(async (repo) => {
    await repo.lockTree();
    return work(repo, await repo.findAllAdmin());
  }));

  return {
    forUser,

    // Toàn bộ cây cho trang Quản lý menu.
    async tree() {
      return buildAdminTree(await base.repository().findAllAdmin());
    },

    /** Danh sách quyền cho dropdown trong form. */
    permissions() {
      return base.repository().findPermissions();
    },

    // Một mục menu; kiểm tra định dạng id trước.
    async getById(id) {
      return getById(parseMenuId(id));
    },

    // Tạo mục menu: kiểm hình dạng, rồi trong transaction có khóa cây thì kiểm cây và ghi.
    // Không gửi sort_order thì xếp cuối nhóm anh em; không gửi is_active thì mặc định bật.
    async create(actor, input) {
      const dto = parseOrThrow(createMenuSchema, input, 'Invalid menu data.', 'body');
      const parentId = dto.parent_id ?? null;
      const shape = {
        type: dto.type,
        title: dto.title ?? null,
        path: dto.path ?? null,
        isExternal: dto.is_external ?? false,
        isCollapse: dto.is_collapse ?? false,
      };
      assertShape(shape);

      const menuId = await withTreeLock((repo, rows) => {
        assertTree(rows, [{ id: PENDING_ID, parentId }]);
        return repo.createMenu({
          key: dto.menu_key,
          parentId,
          ...shape,
          icon: dto.icon ?? null,
          badge: dto.badge ?? null,
          badgeVariant: dto.badge_variant ?? null,
          permissionId: dto.permission_id ?? null,
          sortOrder: dto.sort_order ?? nextSortOrder(rows, parentId),
          isActive: dto.is_active ?? true,
          collapseTitle: dto.collapse_title ?? null,
          expandTitle: dto.expand_title ?? null,
          actorId: actor.userId,
        });
      });
      log.operation('CREATE', 'menu', { menuId, key: dto.menu_key });
      return getById(menuId);
    },

    /**
     * Sửa một dòng; trường nào không gửi thì giữ nguyên, gửi null là xóa giá trị.
     * Kiểm hình dạng trên KẾT QUẢ SAU KHI TRỘN, không phải trên patch: đổi item thành heading
     * mà không gửi path vẫn là một heading còn nguyên path.
     */
    async update(actor, id, input) {
      const menuId = parseMenuId(id);
      const dto = parseOrThrow(updateMenuSchema, input, 'Invalid menu data.', 'body');
      const current = await withTreeLock(async (repo, rows) => {
        const row = base.orNotFound(rows.find((r) => r.id === menuId), ...MENU_NOT_FOUND);

        const pick = (key, fallback) => (dto[key] === undefined ? fallback : dto[key]);
        assertShape({
          type: pick('type', row.type),
          title: pick('title', row.title),
          path: pick('path', row.path),
          isExternal: pick('is_external', row.isExternal),
          isCollapse: pick('is_collapse', row.isCollapse),
        });
        if (dto.parent_id !== undefined) assertTree(rows, [{ id: menuId, parentId: dto.parent_id }]);

        await repo.updateMenu(menuId, {
          parentId: dto.parent_id,
          type: dto.type,
          title: dto.title,
          path: dto.path,
          icon: dto.icon,
          badge: dto.badge,
          badgeVariant: dto.badge_variant,
          permissionId: dto.permission_id,
          sortOrder: dto.sort_order,
          isActive: dto.is_active,
          isExternal: dto.is_external,
          isCollapse: dto.is_collapse,
          collapseTitle: dto.collapse_title,
          expandTitle: dto.expand_title,
        }, actor.userId);
        return row;
      });
      log.operation('UPDATE', 'menu', { menuId, key: current.key });
      return getById(menuId);
    },

    /**
     * Xóa hẳn. Còn con thì không xóa được (FK RESTRICT). FE nên mời người dùng TẮT
     * (is_active: false) trước: tắt giữ nguyên icon, thứ tự, quyền và bật lại được.
     */
    async remove(id) {
      const menuId = parseMenuId(id);
      const row = await getById(menuId);
      try {
        await base.repository().deleteMenu(menuId);
      } catch (error) {
        const state = error?.parent?.code ?? error?.original?.code;
        if (error?.name === 'SequelizeForeignKeyConstraintError' || state === '23503')
          throw rule('MENU_HAS_CHILDREN',
            'This item still has child items and cannot be deleted. Delete or move the child items first, or disable this item to hide the whole branch.');
        throw error;
      }
      log.operation('DELETE', 'menu', { menuId, key: row.key });
      return { menu_id: menuId, deleted: true };
    },

    /** Kéo thả: ghi vị trí mới của nhiều dòng trong một transaction, kiểm TOÀN BỘ cây sau khi áp. */
    async reorder(actor, input) {
      const dto = parseOrThrow(reorderMenuSchema, input, 'Invalid ordering list.', 'body');
      const items = dto.items.map((item) => ({ id: item.id, parentId: item.parent_id, sortOrder: item.sort_order }));
      // Cùng một id hai lần với hai vị trí: câu UPDATE sau thắng, khác thứ người dùng thấy trên màn hình.
      if (new Set(items.map((item) => item.id)).size !== items.length)
        throw rule('MENU_ORDER_DUPLICATE_ID', 'The ordering list contains duplicate ids.');

      await withTreeLock(async (repo, rows) => {
        const known = new Set(rows.map((row) => row.id));
        if (items.some((item) => !known.has(item.id))) throw new AppError(404, ...MENU_NOT_FOUND);
        assertTree(rows, items);
        await repo.reorder(items, actor.userId);
      });
      log.operation('UPDATE', 'menu', { action: 'reorder', count: items.length });
      return { updated: items.length };
    },
  };
}
