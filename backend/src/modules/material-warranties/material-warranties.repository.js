import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Bảo hành linh kiện (bảng material_warranty, schema PHẦN 33). Dùng chung cho báo giá (tạo PENDING),
// nghiệm thu (kích hoạt) và văn phòng (đổi mới / hủy); luôn chạy trên transaction được truyền vào.
export function createMaterialWarrantyRepository(context) {
  const { models, database, options } = ormContext(context);
  const { material_warranty: MaterialWarranty } = models;

  return {
    // Thêm các dòng bảo hành PENDING (lúc thợ lưu báo giá). rows rỗng thì bỏ qua.
    async insertPending(rows) {
      if (rows.length) await MaterialWarranty.bulkCreate(rows.map((r) => ({ ...r, warranty_status: 'PENDING' })), { ...options });
    },

    // Nghiệm thu PASSED: kích hoạt các dòng PENDING của đơn thuộc báo giá đã APPROVED.
    // Bắt đầu = startYmd (ngày nghiệm thu giờ VN), hết hạn = bắt đầu + số ngày đã chụp. Chạy lại không đổi gì (chỉ PENDING).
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
    async findById(warrantyId, requestId, { forUpdate = false } = {}) {
      return MaterialWarranty.findOne({
        ...options, where: { material_warranty_id: warrantyId, request_id: requestId }, raw: true,
        ...(forUpdate ? { lock: true } : {}),
      });
    },

    // Cập nhật dòng bảo hành rồi đọc lại.
    async update(warrantyId, fields) {
      await MaterialWarranty.update({ ...fields, updated_at: new Date() }, { ...options, where: { material_warranty_id: warrantyId } });
      return MaterialWarranty.findOne({ ...options, where: { material_warranty_id: warrantyId }, raw: true });
    },

    // Tạo dòng bảo hành (linh kiện thay mới), trả object thường.
    async insert(fields) {
      const row = await MaterialWarranty.create(fields, { ...options });
      return row.get({ plain: true });
    },
  };
}
