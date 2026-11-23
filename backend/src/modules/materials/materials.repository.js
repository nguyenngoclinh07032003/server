import { ormContext } from '../../db/orm-context.js';

// Bảng hrmss.material: chỉ đọc cho bảng giá công khai. Chỉ lấy đúng các cột được phép trả ra ngoài.
// createMaterialsRepository: tạo tầng truy vấn bảng vật tư; nhận context (transaction hoặc mặc định).
export function createMaterialsRepository(context) {
  const { models, options } = ormContext(context);
  const { material: Material } = models;
  return {
    // Toàn bộ vật tư (tên, đơn vị, giá) theo ID tăng dần; lọc theo tên làm ở service.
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
