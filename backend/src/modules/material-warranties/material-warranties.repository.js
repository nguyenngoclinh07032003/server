import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';
import { partWarrantyCode } from './material-warranties.policy.js';

const WRITABLE = ['request_id', 'quotation_item_id', 'material_id', 'serial_number', 'external_warranty_code', 'warranty_code', 'warranty_days',
  'warranty_start_date', 'warranty_end_date', 'warranty_status', 'replaces_id', 'status_reason', 'status_changed_by',
  'status_changed_at'];

// Bảo hành linh kiện (bảng material_warranty, schema PHẦN 33). Dùng chung cho báo giá (tạo PENDING),
// nghiệm thu (kích hoạt) và văn phòng (đổi mới / hủy); luôn chạy trên transaction được truyền vào.
export function createMaterialWarrantyRepository(context) {
  const { database, options } = ormContext(context);
  // touchUpdatedAt: mỗi lần sửa tự ghi updated_at theo giờ DB.
  const base = createBaseRepository(context, { model: 'material_warranty', idColumn: 'material_warranty_id', writable: WRITABLE, touchUpdatedAt: true });

  return {
    // Thêm các dòng bảo hành PENDING (lúc thợ lưu báo giá). rows rỗng thì bỏ qua.
    async insertPending(rows) {
      await base.insertMany(rows.map((r) => ({ ...r, warranty_status: 'PENDING' })));
    },

    // Sinh count mã bảo hành linh kiện mua ngoài tiếp theo của đơn (BHLK-<mã đơn>[-n]).
    // Khóa dòng đơn trước khi đếm để hai lần báo giá cùng lúc không sinh trùng; dòng thay mới (replaces_id) giữ mã cũ nên không đếm.
    async nextPartCodes(requestId, count) {
      if (count <= 0) return [];
      const [request] = await database.query(
        'SELECT request_code FROM hrmss.service_request WHERE request_id = :requestId FOR UPDATE',
        { ...options, replacements: { requestId }, type: QueryTypes.SELECT });
      const [{ used }] = await database.query(`SELECT count(*)::int AS used FROM hrmss.material_warranty
        WHERE request_id = :requestId AND warranty_code IS NOT NULL AND replaces_id IS NULL`,
      { ...options, replacements: { requestId }, type: QueryTypes.SELECT });
      return Array.from({ length: count }, (_, i) => partWarrantyCode(request.request_code, used + i + 1));
    },

    // Nghiệm thu PASSED: kích hoạt các dòng PENDING của đơn thuộc báo giá đã APPROVED.
    // Bắt đầu = startYmd (ngày sau ngày nghiệm thu, giờ VN — warrantyStartYmd), hết hạn = bắt đầu + số ngày đã chụp. Chạy lại không đổi gì (chỉ PENDING).
    // Trả số dòng được kích hoạt.
    async activateForRequest(requestId, startYmd) {
      const rows = await database.query(`
        UPDATE hrmss.material_warranty mw
        SET warranty_status = 'ACTIVE', warranty_start_date = CAST(:start AS date),
            warranty_end_date = CAST(:start AS date) + mw.warranty_days,
            updated_at = statement_timestamp() AT TIME ZONE 'UTC'
        FROM hrmss.quotation_item qi
        JOIN hrmss.quotation q ON q.quotation_id = qi.quotation_id
        WHERE mw.quotation_item_id = qi.quotation_item_id AND q.quotation_status = 'APPROVED'
          AND mw.request_id = :requestId AND mw.warranty_status = 'PENDING'
        RETURNING mw.material_warranty_id`,
      { ...options, replacements: { requestId, start: startYmd }, type: QueryTypes.SELECT });
      return rows.length;
    },

    // Dòng bảo hành theo id, phải thuộc đúng đơn; null nếu không khớp. forUpdate = khóa dòng.
    findById(warrantyId, requestId, { forUpdate = false } = {}) {
      return base.findById(warrantyId, { where: { request_id: requestId }, forUpdate });
    },

    // Cập nhật dòng bảo hành rồi đọc lại.
    update(warrantyId, fields) {
      return base.update(warrantyId, fields);
    },

    // Tạo dòng bảo hành (linh kiện thay mới), trả object thường.
    insert: base.insert,
  };
}
