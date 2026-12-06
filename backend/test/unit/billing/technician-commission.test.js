// Kiểm tra công thức hoa hồng thợ (formulas.technicianCommission) theo quy tắc nhóm chốt 04/12/2026:
// 15% × tổng (giá × số lượng) các dịch vụ của đơn, giá trước giảm giá, không tính vật tư, đơn bảo hành 0đ,
// làm tròn xuống đến 1.000đ. Nếu ai đó tạm thay thân hàm bằng notImplemented (AIAS Mức 1),
// các ca dưới đây được bỏ qua (skip) để CI không đỏ.
import test from 'node:test';
import assert from 'node:assert/strict';
import { technicianCommission, isFormulaNotImplemented } from '../../../src/shared/pricing/formulas.js';
import { TECHNICIAN_COMMISSION } from '../../../src/shared/constants/loyalty.js';

// Đầu vào giống billing.service.getTechnicianBill gom.
const input = (services, extra = {}) => ({
  services: services.map(([price, quantity = 1], i) => ({ service_id: i + 1, name: `DV${i + 1}`, price, quantity })),
  items: [],
  labor_share_percent: TECHNICIAN_COMMISSION.labor_share_percent,
  material_commission_percent: TECHNICIAN_COMMISSION.material_commission_percent,
  request_type: 'STANDARD',
  amount_due: 0,
  assignment_role: 'LEAD',
  team_size: 1,
  ...extra,
});

let implemented = true;
try {
  technicianCommission(input([[100000]]));
} catch (error) {
  if (!isFormulaNotImplemented(error)) throw error;
  implemented = false;
}
const skip = implemented ? false : 'technicianCommission chưa được viết (AIAS Mức 1)';

const CASES = [
  ['1 dịch vụ 200.000đ -> 30.000đ', input([[200000]]), 30000],
  ['2 dịch vụ 200.000đ + 300.000đ -> cộng hết: 75.000đ', input([[200000], [300000]]), 75000],
  ['1 dịch vụ 150.000đ × 2 máy -> 45.000đ', input([[150000, 2]]), 45000],
  ['15% = 49.999,95đ -> làm tròn xuống 49.000đ', input([[333333]]), 49000],
  ['dưới 1.000đ -> 0đ', input([[5000]]), 0],
  ['không có dịch vụ -> 0đ', input([]), 0],
  ['đơn bảo hành -> 0đ', input([[200000]], { request_type: 'WARRANTY' }), 0],
  ['vật tư không tính', input([[200000]], { items: [
    { item_type: 'MATERIAL', unit_price: 500000, quantity: 1, is_external_purchase: false },
    { item_type: 'MATERIAL', unit_price: 300000, quantity: 1, is_external_purchase: true },
  ] }), 30000],
  ['giá trước giảm giá: số tiền khách trả (đã giảm) không ảnh hưởng', input([[200000]], { amount_due: 150000 }), 30000],
  ['lấy tỷ lệ từ đầu vào, không viết cứng 15', input([[200000]], { material_commission_percent: 10 }), 20000],
];

for (const [name, data, expected] of CASES) {
  test(`Hoa hồng thợ: ${name}`, { skip }, () => {
    const amount = technicianCommission(data);
    assert.equal(amount, expected);
    assert.ok(Number.isInteger(amount) && amount >= 0 && amount % 1000 === 0);
  });
}
