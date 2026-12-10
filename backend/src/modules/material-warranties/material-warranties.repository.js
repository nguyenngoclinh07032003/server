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
  const { database, models, options } = ormContext(context);
  // touchUpdatedAt: mỗi lần sửa tự ghi updated_at theo giờ DB.
  const base = createBaseRepository(context, { model: 'material_warranty', idColumn: 'material_warranty_id', writable: WRITABLE, touchUpdatedAt: true });

  return {
    // Thêm các dòng bảo hành PENDING (lúc thợ lưu báo giá). rows rỗng thì bỏ qua.
    async insertPending(rows) {
      await base.insertMany(rows.map((r) => ({ ...r, warranty_status: 'PENDING' })));
    },

    // Sinh count mã bảo hành linh kiện tiếp theo của đơn (BHLK-<mã đơn>[-n]).
    // Khóa dòng đơn trước khi đọc để hai lần báo giá cùng lúc không sinh trùng. Lấy số đuôi lớn nhất đã cấp (không đếm số dòng):
    // báo giá bị sửa lại thì dòng PENDING của nó bị xóa, đếm sẽ cấp lại số mà báo giá khác đang giữ.
    async nextPartCodes(requestId, count) {
      if (count <= 0) return [];
      const [request] = await database.query(
        'SELECT request_code FROM hrmss.service_request WHERE request_id = :requestId FOR UPDATE',
        { ...options, replacements: { requestId }, type: QueryTypes.SELECT });
      const prefix = partWarrantyCode(request.request_code, 1);
      const [{ used }] = await database.query(`SELECT COALESCE(MAX(CASE
          WHEN warranty_code = :prefix THEN 1
          WHEN substring(warranty_code FROM char_length(:prefix) + 1) ~ '^-[0-9]{1,9}$'
            THEN substring(warranty_code FROM char_length(:prefix) + 2)::int
        END), 0)::int AS used
        FROM hrmss.material_warranty
        WHERE request_id = :requestId AND warranty_code LIKE :prefix || '%'`,
      { ...options, replacements: { requestId, prefix }, type: QueryTypes.SELECT });
      return Array.from({ length: count }, (_, i) => partWarrantyCode(request.request_code, used + i + 1));
    },

    // Nghiệm thu PASSED: kích hoạt các dòng PENDING của đơn thuộc báo giá đã APPROVED.
    // Bắt đầu = startYmd (ngày nghiệm thu, giờ VN — warrantyStartYmd), hết hạn = bắt đầu + số ngày đã chụp. Chạy lại không đổi gì (chỉ PENDING).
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

    // ---- Văn phòng nhập bảo hành linh kiện mua ngoài (27/11/2026) ----
    // Dòng báo giá của đúng đơn kèm trạng thái báo giá; null nếu không khớp. forUpdate = khóa dòng báo giá
    // (hai nhân viên nhập cùng lúc không tạo trùng bảo hành).
    async findQuotationItem(itemId, requestId, { forUpdate = false } = {}) {
      const [row] = await database.query(`SELECT qi.quotation_item_id, qi.material_id, qi.item_type, qi.is_external_purchase,
          qi.receipt_attachment_id, q.quotation_status
        FROM hrmss.quotation_item qi JOIN hrmss.quotation q ON q.quotation_id = qi.quotation_id
        WHERE qi.quotation_item_id = :itemId AND q.request_id = :requestId${forUpdate ? ' FOR UPDATE OF qi' : ''}`,
      { ...options, replacements: { itemId, requestId }, type: QueryTypes.SELECT });
      return row ?? null;
    },

    // Dòng bảo hành đang mở (PENDING / ACTIVE) của một dòng báo giá; null nếu chưa có. Khóa dòng.
    async findOpenByItem(itemId) {
      return models.material_warranty.findOne({
        ...options, raw: true, lock: true,
        where: { quotation_item_id: itemId, warranty_status: ['PENDING', 'ACTIVE'] },
      });
    },

    // Lúc lập biên bản nghiệm thu PASSED đầu tiên của đơn (bảo hành bắt đầu ngay ngày nghiệm thu); null nếu chưa nghiệm thu.
    async firstPassedAcceptanceAt(requestId) {
      const row = await models.acceptance_record.findOne({
        ...options, raw: true, attributes: ['acceptance_date'],
        where: { request_id: requestId, acceptance_outcome: 'PASSED' }, order: [['acceptance_date', 'ASC']],
      });
      return row?.acceptance_date ?? null;
    },
  };
}
