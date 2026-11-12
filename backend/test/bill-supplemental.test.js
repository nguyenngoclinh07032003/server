// Hóa đơn: báo giá phát sinh (sửa thêm, linh kiện mua ngoài) CỘNG THÊM vào tiền dịch vụ đã đặt / báo giá ban đầu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBill } from '../src/shared/pricing/bill.js';
import { formulas } from '../src/shared/pricing/formulas.js';
import { quotationItemInputSchema } from '../src/modules/technician-jobs/technician-jobs.validator.js';

const request = { request_type: 'STANDARD', request_status: 'PENDING_PAYMENT', goods_amount: '300000',
  product_discount_amount: '0', combo_discount_amount: '0', voucher_discount_amount: '0', tier_part_discount_percent: '0' };
const quote = (type, total, items = []) => ({ quotation_type: type, quotation_status: 'APPROVED', total_amount: String(total), items });
const part = { item_type: 'MATERIAL', unit_price: '150000', quantity: '1', is_external_purchase: true };

test('Hóa đơn: chưa có báo giá -> tiền đã đặt; phát sinh cộng thêm; báo giá ban đầu thay tiền đặt rồi cộng phát sinh', () => {
  assert.equal(buildBill(formulas, { request }).amount_due, 300000);

  const extra = buildBill(formulas, { request, quotations: [quote('SUPPLEMENTAL', 150000, [part])] });
  assert.equal(extra.amount_due, 450000, '300.000 dịch vụ + 150.000 linh kiện mua ngoài');
  assert.deepEqual([extra.supplemental_total, extra.external_purchase_total], [150000, 150000]);

  const both = buildBill(formulas, { request, quotations: [quote('INITIAL', 400000), quote('SUPPLEMENTAL', 100000)] });
  assert.equal(both.amount_due, 500000, 'báo giá ban đầu 400.000 thay tiền đặt + phát sinh 100.000');

  // Báo giá chưa duyệt / bị từ chối không tính.
  const rejected = buildBill(formulas, { request, quotations: [{ ...quote('SUPPLEMENTAL', 150000), quotation_status: 'REJECTED' }] });
  assert.equal(rejected.amount_due, 300000);
});

test('Báo giá: chỉ dòng MATERIAL / OTHER được đánh dấu mua ngoài', () => {
  const line = { description_snapshot: 'Tụ nguồn mua ngoài', quantity: 1, unit_price: 150000, external_purchase: true };
  assert.equal(quotationItemInputSchema.safeParse({ ...line, item_type: 'MATERIAL' }).success, true);
  assert.equal(quotationItemInputSchema.safeParse({ ...line, item_type: 'OTHER' }).success, true);
  assert.equal(quotationItemInputSchema.safeParse({ ...line, item_type: 'LABOR' }).success, false);
  assert.equal(quotationItemInputSchema.parse({ ...line, external_purchase: undefined, item_type: 'LABOR' }).external_purchase, false);
});
