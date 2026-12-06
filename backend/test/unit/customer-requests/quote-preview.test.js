import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerRequestsService } from '../../../src/modules/customer-requests/customer-requests.service.js';
import { createBillingOps } from '../../../src/modules/billing/billing.service.js';
import { noopDispatch } from '../../../src/modules/dispatch/dispatch.service.js';

// Fake tối thiểu: 2 dịch vụ đang bán, voucher công khai THO20 (giảm 20.000đ cho đơn từ 150.000đ).
function build() {
  const services = [
    { service_id: '80', service_name: 'Vệ sinh máy lạnh', base_price: '180000.00' },
    { service_id: '91', service_name: 'Vệ sinh máy giặt', base_price: '250000.00' },
  ];
  const writes = [];
  const repo = {
    async findOrCreateCustomer() { return { customer_id: '1', lifetime_points: 0 }; },
    async findActiveServicesByIds(ids) { return services.filter((s) => ids.includes(s.service_id)); },
    async insertServiceRequest() { writes.push('insert'); },
  };
  const billingRepo = {
    async findWalletVoucherByCode() { return null; },
    async findVoucherTemplate({ voucher_code }) {
      return voucher_code === 'THO20'
        ? { voucher_id: 1, voucher_source: 'PUBLIC', voucher_code: 'THO20', is_active: true, discount_amount: '20000', min_order_amount: '150000' }
        : null;
    },
  };
  const service = createCustomerRequestsService({ dispatch: noopDispatch,
    transaction: (work) => work({}), repository: () => repo, billing: () => createBillingOps(billingRepo),
  });
  return { service, writes };
}

test('Quote preview: gộp dòng trùng, tính combo + voucher như lúc đặt, không ghi gì', async () => {
  const { service, writes } = build();
  const p = await service.quotePreview('57', {
    items: [{ service_id: 80, qty: 1 }, { service_id: 80, quantity: 1 }, { service_id: 91 }],
    voucher_code: 'tho20',
  });
  assert.deepEqual(p.lines.map((l) => [l.service_id, l.quantity, l.line_total]), [[80, 2, 360000], [91, 1, 250000]]);
  assert.equal(p.goods_amount, 610000);
  // 3 thiết bị: -10%, tối đa 120.000đ.
  assert.equal(p.combo_discount_amount, 61000);
  assert.equal(p.voucher_code, 'THO20');
  assert.equal(p.voucher_discount_amount, 20000);
  assert.equal(p.estimated_total, 610000 - 61000 - 20000);
  assert.equal(p.pricing_pending, false);
  assert.ok(p.tier.tier_code);
  assert.deepEqual(writes, []);
});

test('Quote preview: dịch vụ không bán, voucher không tồn tại, body lạ đều bị từ chối', async () => {
  const { service } = build();
  await assert.rejects(service.quotePreview('57', { items: [{ service_id: 999 }] }), (e) => e.code === 'INVALID_SERVICE');
  await assert.rejects(service.quotePreview('57', { items: [{ service_id: 80 }], voucher_code: 'NOPE99' }), (e) => e.status === 404);
  await assert.rejects(service.quotePreview('57', { items: [] }), (e) => e.status === 400);
  // Trường ngoài form đặt đơn vẫn bị chặn.
  await assert.rejects(service.quotePreview('57', { items: [{ service_id: 80 }], hack: 1 }), (e) => e.status === 400);
  await assert.rejects(service.quotePreview('57', { items: [{ service_id: 80 }], customer_id: 9 }), (e) => e.status === 400);
});

test('Quote preview: app gửi nguyên form đặt lịch (địa chỉ, giờ hẹn, mô tả...) vẫn tính giá, các trường đó bị bỏ qua', async () => {
  const { service, writes } = build();
  const items = [{ service_id: 80, qty: 1 }];
  const plain = await service.quotePreview('57', { items, voucher_code: 'THO20' });
  // Đúng các trường app gửi (log 27/11/2026 báo 400 "Unrecognized key(s)"), kể cả giá trị chưa điền / sai định dạng.
  const full = await service.quotePreview('57', {
    items, voucher_code: 'THO20',
    service_address_id: 101, preferred_time: '2026-11-28T01:00:00.000Z', problem_description: 'Máy lạnh chảy nước',
    site_condition: 'APARTMENT', preferred_payment_method: 'CASH',
    new_address: null, preferred_time_end: '', preferred_technician_code: null,
  });
  assert.deepEqual(full, plain);
  assert.deepEqual(writes, []);
});
