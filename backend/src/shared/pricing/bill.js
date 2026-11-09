// Ghép hóa đơn của một đơn từ dữ liệu DB: chỉ gom số liệu và GỌI các hàm trong formulas.js.
// Không có phép tính tiền nào ở đây ngoài cộng dồn dòng báo giá (đơn giá × số lượng là dữ liệu đã chốt).

const LABOR_TYPES = new Set(['SERVICE', 'LABOR', 'OTHER']);
const money = (value) => Number(value ?? 0);
const lineAmount = (line) => money(line.unit_price) * Number(line.quantity ?? 0);

/**
 * Tiền lúc đặt đơn (ghi vào service_request): tiền hàng, giảm giá sản phẩm, combo, voucher, tổng tạm tính.
 * @param {object} formulas
 * @param {Array<{price:number, qty:number}>} lines  giá dịch vụ hiện hành × số lượng
 * @param {object|null} voucher  dòng hrmss.voucher đã kiểm tra hợp lệ (null = không dùng voucher)
 */
export function bookingAmounts(formulas, lines, voucher = null) {
  const priced = lines.map((l) => ({ list_price: money(l.price), price: money(l.price), qty: Number(l.qty) }));
  const goods = formulas.orderGoods(priced);
  const combo = formulas.comboDiscount(priced);
  const subtotal = money(goods.goods_amount) - money(goods.product_discount_amount) - money(combo.amount);
  const voucherAmount = voucher ? formulas.voucherDiscount(voucher, subtotal) : 0;
  const estimated = formulas.amountDue({
    request_type: 'STANDARD', cancelled: false, inspection_fee: 0, booked_amount: subtotal, quotation_total: null,
    tier_part_discount: 0, voucher_discount: voucherAmount, late_discount: 0,
  });
  return {
    goods_amount: money(goods.goods_amount),
    product_discount_amount: money(goods.product_discount_amount),
    combo_discount_amount: money(combo.amount),
    combo_label: combo.label ?? null,
    voucher_discount_amount: voucherAmount,
    estimated_total: estimated,
  };
}

/**
 * @param {object} formulas  bộ hàm (shared/pricing/formulas.js)
 * @param {object} input
 * @param {object} input.request       dòng service_request (cột tiền đã chốt lúc đặt + tỷ lệ bồi thường muộn)
 * @param {Array}  input.quotations     các báo giá APPROVED của đơn, mỗi cái có items[] (item_type, unit_price, quantity)
 * @param {number} input.inspectionFee  phí kiểm tra khi hủy (env)
 */
export function buildBill(formulas, { request, quotations = [], inspectionFee = 0 }) {
  const approved = quotations.filter((q) => q.quotation_status === 'APPROVED');
  const items = approved.flatMap((q) => q.items ?? []);
  const hasQuote = approved.length > 0;
  const materialLines = items.filter((i) => i.item_type === 'MATERIAL');
  const laborFromQuote = items.filter((i) => LABOR_TYPES.has(i.item_type)).reduce((s, i) => s + lineAmount(i), 0);
  const quotationTotal = hasQuote ? approved.reduce((s, q) => s + money(q.total_amount), 0) : null;

  const goods = money(request.goods_amount);
  const productDiscount = money(request.product_discount_amount);
  const combo = money(request.combo_discount_amount);
  const booked = goods - productDiscount - combo;
  const voucher = money(request.voucher_discount_amount);
  const cancelled = String(request.request_status ?? '').startsWith('CANCELLED');

  const tierPart = hasQuote
    ? formulas.tierPartDiscount(materialLines, money(request.tier_part_discount_percent))
    : 0;
  const late = Number(request.late_compensation_percent) > 0
    ? formulas.lateDiscount(hasQuote ? laborFromQuote : booked,
        money(request.late_compensation_percent),
        request.late_compensation_max == null ? null : money(request.late_compensation_max))
    : 0;

  const amount = formulas.amountDue({
    request_type: request.request_type ?? 'STANDARD',
    cancelled,
    inspection_fee: money(inspectionFee),
    booked_amount: booked,
    quotation_total: quotationTotal,
    tier_part_discount: tierPart,
    voucher_discount: voucher,
    late_discount: late,
  });

  return {
    goods_amount: goods,
    product_discount_amount: productDiscount,
    combo_discount_amount: combo,
    combo_label: request.combo_label ?? null,
    booked_amount: booked,
    quotation_total: quotationTotal,
    tier_code: request.customer_tier_code ?? null,
    tier_part_discount_percent: money(request.tier_part_discount_percent),
    tier_part_discount_amount: tierPart,
    voucher_code: request.voucher_code_snapshot ?? null,
    voucher_discount_amount: voucher,
    late_discount_amount: late,
    amount_due: amount,
  };
}
