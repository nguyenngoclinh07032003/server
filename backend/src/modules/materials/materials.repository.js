// ormContext: chuẩn hóa ngữ cảnh Sequelize (models + transaction options) để truy vấn DB.
import { ormContext } from '../../db/orm-context.js';

// Bảng hrmss.material: chỉ đọc cho bảng giá công khai. Chỉ lấy đúng các cột được phép trả ra ngoài.
// createMaterialsRepository: tạo tầng truy vấn bảng vật tư; nhận context (transaction hoặc mặc định).
export function createMaterialsRepository(context) {
  // Lấy bộ models Sequelize và options (transaction nếu có) từ context.
  const { models, options } = ormContext(context);
  // Material: model ánh xạ bảng hrmss.material.
  const { material: Material } = models;
  return {
    // listPublic: đọc toàn bộ danh sách vật tư (chỉ 4 cột công khai, sắp theo material_id tăng dần, trả object thuần).
    async listPublic() {
      return Material.findAll({
        ...options,
        attributes: ['material_id', 'material_name', 'unit_of_measure', 'unit_price'],
        order: [['material_id', 'ASC']],
        raw: true,
      });
    },
  };
}
