import { ormContext } from '../../db/orm-context.js';

// Bảng hrmss.material: chỉ đọc cho bảng giá công khai. Chỉ lấy đúng các cột được phép trả ra ngoài.
export function createMaterialsRepository(context) {
  const { models, options } = ormContext(context);
  const { material: Material } = models;
  return {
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
