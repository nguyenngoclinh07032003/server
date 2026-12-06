// Đối chiếu công thức tiền của backend với CHÍNH code app (do Linh viết tay) — app là chuẩn.
// voucherDiscount, comboDiscountFor: nạp thẳng từ appmobile/src/constants/data.js và so từng kết quả.
// Các hàm trong AppContext.js (dính React Native, không nạp được ở Node): kiểm bằng ví dụ tính tay theo app.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  orderGoods, comboDiscount, voucherDiscount, tierPartDiscount, lateDiscount, amountDue, pointsForCompletedOrder,
} from '../src/shared/pricing/formulas.js';

const appData = [
  new URL('../../../appmobile/src/constants/data.js', import.meta.url), // Checkout mobile cùng cấp với server.
  new URL('../../appmobile/src/constants/data.js', import.meta.url),
  new URL('../appmobile/src/constants/data.js', import.meta.url),
].find((file) => fs.existsSync(file));

async function loadAppData() {
  // data.js là ES module nhưng appmobile không khai "type": "module" -> chép sang .mjs tạm để Node nạp.
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hrmss-app-')), 'data.mjs');
  fs.copyFileSync(appData, tmp);
  return import(pathToFileURL(tmp).href);
}

// Voucher của app {min, discount, percent, max} -> dòng hrmss.voucher.
const toDbVoucher = (v) => ({
  min_order_amount: v.min ?? 0, discount_amount: v.discount ?? null,
  discount_percent: v.percent ?? null, max_discount_amount: v.max ?? null,
});

test('voucherDiscount khớp app với mọi voucher của app và nhiều mức tạm tính', { skip: !appData && 'không tìm thấy fixture appmobile/src/constants/data.js' }, async () => {
  const app = await loadAppData();
  // App không còn danh sách voucher cứng: voucher lấy từ backend (bảng hrmss.voucher, database/schema.sql),
  // đã đổi sang dạng app dùng {discount, percent, max, min} như syncService.mapWalletVoucher.
  const SEEDED_VOUCHERS = [
    { code: 'THO20', discount: 20000, min: 150000 },
    { code: 'HRMSS10', percent: 10, max: 50000 },
    { code: 'DIEM20K', discount: 20000 },
    { code: 'DIEM50K', discount: 50000 },
    { code: 'DIEM15', percent: 15, max: 100000 },
    { code: 'TRE20', percent: 20, max: 100000 },
    { code: 'TRE50', percent: 50, max: 200000 },
    { code: 'XINLOI', discount: 30000 },
    { code: 'XINLOI20', discount: 20000 },
  ];
  const vouchers = [...SEEDED_VOUCHERS,
    { discount: 20000, min: 0 }, { percent: 20, max: 100000 }, { percent: 50, max: 200000 }, { percent: 10 }];
  const subtotals = [0, 1, 19999, 50000, 149999, 150000, 180000, 333333, 999999, 5000000];
  for (const v of vouchers) {
    for (const s of subtotals) {
      assert.equal(voucherDiscount(toDbVoucher(v), s), app.voucherDiscount(v, s), `${JSON.stringify(v)} @ ${s}`);
    }
  }
  assert.equal(voucherDiscount(null, 100000), app.voucherDiscount(null, 100000));
  // Cột DECIMAL từ DB là chuỗi.
  assert.equal(voucherDiscount({ min_order_amount: '150000.00', discount_amount: '20000.00' }, 200000), 20000);
});

test('comboDiscount khớp app (comboDiscountFor) với các giỏ 1..6 thiết bị', { skip: !appData && 'không tìm thấy fixture appmobile/src/constants/data.js' }, async () => {
  const app = await loadAppData();
  // Bản app mới không có danh mục cứng (nạp từ GET /customer/services): nạp vài dịch vụ mẫu bằng chính hàm của app.
  if (!app.ALL_SERVICES.length && typeof app.syncCatalogFromBackend === 'function') {
    app.syncCatalogFromBackend({ services: [
      { service_id: 80, category_id: 1, service_name: 'Vệ sinh máy lạnh', base_price: '180000.00' },
      { service_id: 81, category_id: 1, service_name: 'Nạp gas máy lạnh', base_price: '400000.00' },
      { service_id: 86, category_id: 3, service_name: 'Vệ sinh tủ lạnh', base_price: '200000.00' },
      { service_id: 91, category_id: 2, service_name: 'Vệ sinh máy giặt', base_price: '300000.00' },
      { service_id: 79, category_id: 1, service_name: 'Sửa chữa điều hòa', base_price: '250000.00' },
      { service_id: 103, category_id: 6, service_name: 'Vệ sinh quạt điều hòa', base_price: '100000.00' },
    ] });
  }
  const ids = app.ALL_SERVICES.map((s) => s.id);
  const carts = [];
  for (let n = 0; n < 60; n += 1) {
    const size = 1 + (n % 3);
    carts.push(Array.from({ length: size }, (_, i) => ({ id: ids[(n * 7 + i * 5) % ids.length], qty: 1 + ((n + i) % 3) })));
  }
  for (const cart of carts) {
    const expected = app.comboDiscountFor(cart);
    const got = comboDiscount(cart.map((it) => ({ price: app.getService(it.id).price, qty: it.qty })));
    assert.equal(got.amount, expected.amount, JSON.stringify(cart));
    assert.equal(got.label, expected.label || null, JSON.stringify(cart));
  }
});

test('Các công thức còn lại tính đúng như app (ví dụ tính tay)', () => {
  // BookingScreens.js:439-440
  assert.deepEqual(orderGoods([{ list_price: 200000, price: 180000, qty: 2 }, { list_price: 0, price: 400000, qty: 1 }]),
    { goods_amount: 800000, product_discount_amount: 40000 });
  // AppContext.js:80-87 — chỉ dòng vật tư, làm tròn
  assert.equal(tierPartDiscount([{ unit_price: 250000, quantity: 1 }, { unit_price: 350000, quantity: 1 }], 5), 30000);
  assert.equal(tierPartDiscount([{ unit_price: 123457, quantity: 1 }], 10), 12346);
  assert.equal(tierPartDiscount([], 10), 0);
  assert.equal(tierPartDiscount([{ unit_price: 100000, quantity: 1 }], 0), 0);
  // AppContext.js:89-96 — trần theo cột, hoặc mặc định 200k khi ≥ 50%, 100k khi < 50%
  assert.equal(lateDiscount(300000, 20, 100000), 60000);
  assert.equal(lateDiscount(1000000, 20, 100000), 100000);
  assert.equal(lateDiscount(1000000, 50, null), 200000);
  assert.equal(lateDiscount(1000000, 20, null), 100000);
  assert.equal(lateDiscount(-5, 20, null), 0);
  assert.equal(lateDiscount(300000, 0, 100000), 0);
  // AppContext.js:98-107
  const base = { request_type: 'STANDARD', cancelled: false, inspection_fee: 0, booked_amount: 360000,
    quotation_total: null, tier_part_discount: 0, voucher_discount: 20000, late_discount: 0 };
  assert.equal(amountDue(base), 340000, 'chưa báo giá: đã đặt − voucher');
  assert.equal(amountDue({ ...base, late_discount: 68000 }), 272000);
  assert.equal(amountDue({ ...base, quotation_total: 1100000, tier_part_discount: 30000, late_discount: 60000 }), 990000);
  assert.equal(amountDue({ ...base, quotation_total: 10000 }), 0, 'không âm');
  assert.equal(amountDue({ ...base, voucher_discount: 500000 }), 0);
  assert.equal(amountDue({ ...base, cancelled: true, inspection_fee: 100000 }), 100000);
  assert.equal(amountDue({ ...base, request_type: 'WARRANTY' }), 0);
  // AppContext.js:1708-1709
  assert.equal(pointsForCompletedOrder({ request_type: 'STANDARD', amount_due: 340000 }), 34);
  assert.equal(pointsForCompletedOrder({ request_type: 'STANDARD', amount_due: 9999 }), 1, 'tối thiểu 1 điểm');
  assert.equal(pointsForCompletedOrder({ request_type: 'STANDARD', amount_due: 0 }), 1);
  assert.equal(pointsForCompletedOrder({ request_type: 'WARRANTY', amount_due: 500000 }), 0);
});
