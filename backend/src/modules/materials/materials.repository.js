import { ormContext } from '../../db/orm-context.js';

// Bảng hrmss.material: bảng giá công khai (chỉ đọc) + văn phòng / quản lý đặt số ngày bảo hành của vật tư.
// Chỉ lấy đúng các cột được phép trả ra ngoài.
// createMaterialsRepository: tạo tầng truy vấn bảng vật tư; nhận context (transaction hoặc mặc định).
const PUBLIC_COLUMNS = ['material_id', 'material_name', 'unit_of_measure', 'unit_price', 'warranty_days'];

export function createMaterialsRepository(context) {
  const { models, options } = ormContext(context);
  const { material: Material } = models;
  return {
    // Toàn bộ vật tư (tên, đơn vị, giá, số ngày bảo hành) theo ID tăng dần; lọc theo tên làm ở service.
    async listPublic() {
      return Material.findAll({ ...options, attributes: PUBLIC_COLUMNS, order: [['material_id', 'ASC']], raw: true });
    },

    // Một vật tư theo id; null = không tồn tại.
    async findById(materialId) {
      return Material.findOne({ ...options, attributes: PUBLIC_COLUMNS, where: { material_id: materialId }, raw: true });
    },

    // Đặt số ngày bảo hành của vật tư (null = vật tư tiêu hao, không bảo hành).
    async updateWarrantyDays(materialId, warrantyDays) {
      await Material.update({ warranty_days: warrantyDays }, { ...options, where: { material_id: materialId } });
    },
  };
}
