/**
 * Dòng menu -> node trả cho sidebar.
 *
 * Khóa tùy chọn được BỎ HẲN thay vì gửi null: sidebar phải kiểm cả `!== null` lẫn
 * `!== undefined` trước mỗi lần vẽ thì sớm muộn cũng sai một lần. `heading` và `separator`
 * cho FE biết đang vẽ loại dòng nào; một node không bao giờ có cả `heading` lẫn `title`.
 *
 * KHÔNG trả permission ra: server đã quyết định người này được thấy gì. Gửi kèm luật là mời FE
 * lọc thêm lần nữa, và hai bản luật sẽ lệch nhau.
 */
export function toMenuNode(row, children) {
  if (row.type === 'separator') return { key: row.key, separator: true };
  if (row.type === 'heading') return { key: row.key, heading: row.title ?? '' };
  return {
    key: row.key,
    title: row.title ?? '',
    ...(row.path !== null && { path: row.path }),
    ...(row.icon !== null && { icon: row.icon }),
    ...(row.badge !== null && { badge: row.badge, badgeVariant: row.badgeVariant ?? 'primary' }),
    ...(row.isExternal && { isExternal: true }),
    ...(row.isCollapse && {
      collapse: true,
      ...(row.collapseTitle !== null && { collapseTitle: row.collapseTitle }),
      ...(row.expandTitle !== null && { expandTitle: row.expandTitle }),
    }),
    ...(children.length > 0 && { children }),
  };
}
