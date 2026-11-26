// Ghép hóa đơn của một đơn từ dữ liệu DB: chỉ gom số liệu và GỌI các hàm trong formulas.js.
// Không có phép tính tiền nào ở đây ngoài cộng dồn dòng báo giá (đơn giá × số lượng là dữ liệu đã chốt).
// Nơi dùng: billing.service (tính tiền lúc đặt đơn / xem trước giá, và màn "Hóa đơn" của khách và thợ).

// money: ép tiền về số; null/undefined -> 0 (cột DECIMAL của PostgreSQL trả về dạng chuỗi).
const money = (value) => Number(value ?? 0);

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
  // App (BookingScreens.js:442): subtotal = max(0, goods − productDiscount − combo).
  const subtotal = Math.max(0, money(goods.goods_amount) - money(goods.product_discount_amount) - money(combo.amount));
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

// Đơn bảo hành bị xác định ngoài bảo hành (out_of_warranty_at) tính tiền như đơn thường (app: kind 'repair').
// Đơn kiểm tra hỗ trợ thành viên (giai đoạn 2, warranty_kind FOLLOW_UP_INSPECTION) cũng vậy: chỉ trả báo giá khách đã duyệt
// (linh kiện giảm theo hạng); không có báo giá -> 0đ. Còn lại giữ nguyên loại đơn; thiếu thông tin thì coi là đơn thường.
export const effectiveRequestType = (request) => (request?.out_of_warranty_at || request?.warranty_kind === 'FOLLOW_UP_INSPECTION'
  ? 'STANDARD' : (request?.request_type ?? 'STANDARD'));

// Đơn đã hủy (CANCELLED_BY_CUSTOMER / CANCELLED_BY_STAFF).
// Kiểm tra trạng thái có bắt đầu bằng "CANCELLED" không; thiếu trạng thái -> chuỗi rỗng -> false.
export const isCancelled = (request) => String(request?.request_status ?? '').startsWith('CANCELLED');

/**
 * Hóa đơn hiện tại của đơn: tiền đã đặt, tổng báo giá đã duyệt, các khoản giảm và số tiền phải trả (amount_due).
 * @param {object} formulas  bộ hàm (shared/pricing/formulas.js)
 * @param {object} input
 * @param {object} input.request       dòng service_request (cột tiền đã chốt lúc đặt + tỷ lệ bồi thường muộn)
 * @param {Array}  input.quotations     các báo giá của đơn (chỉ dòng APPROVED được tính), mỗi cái có items[] (item_type, unit_price, quantity)
 * @param {number} input.inspectionFee  phí kiểm tra khi hủy (env)
 */
export function buildBill(formulas, { request, quotations = [], inspectionFee = 0 }) {
  const approved = quotations.filter((q) => q.quotation_status === 'APPROVED');
  const items = approved.flatMap((q) => q.items ?? []);
  const hasQuote = approved.length > 0;
  const materialLines = items.filter((i) => i.item_type === 'MATERIAL');

  const goods = money(request.goods_amount);
  const productDiscount = money(request.product_discount_amount);
  const combo = money(request.combo_discount_amount);
  // App (AppContext.js:76 bookedValue): max(0, goods − productDiscount − combo).
  const booked = Math.max(0, goods - productDiscount - combo);

  // Báo giá ban đầu (INITIAL, trước khi thợ đi) thay tiền đã đặt (sau giảm giá dịch vụ + combo);
  // báo giá phát sinh (SUPPLEMENTAL: sửa thêm, linh kiện mua ngoài...) CỘNG THÊM vào tiền dịch vụ / báo giá ban đầu.
  const sum = (list) => list.reduce((s, q) => s + money(q.total_amount), 0);
  const initial = approved.filter((q) => q.quotation_type !== 'SUPPLEMENTAL');
  const supplementalTotal = sum(approved.filter((q) => q.quotation_type === 'SUPPLEMENTAL'));
  const initialBase = initial.length ? Math.max(0, sum(initial) - productDiscount - combo) : booked;
  const quotationTotal = hasQuote ? initialBase + supplementalTotal : null;
  const externalPurchaseTotal = items.filter((i) => i.is_external_purchase)
    .reduce((s, i) => s + money(i.unit_price) * Number(i.quantity), 0);
  const voucher = money(request.voucher_discount_amount);
  const cancelled = isCancelled(request);

  const tierPart = hasQuote
    ? formulas.tierPartDiscount(materialLines, money(request.tier_part_discount_percent))
    : 0;
  const late = Number(request.late_compensation_percent) > 0
    ? // Như app (lateDiscountAmount): nền = tổng báo giá nếu có, không thì tiền đã đặt.
        formulas.lateDiscount(hasQuote ? quotationTotal : booked,
        money(request.late_compensation_percent),
        request.late_compensation_max == null ? null : money(request.late_compensation_max))
    : 0;

  const amount = formulas.amountDue({
    request_type: effectiveRequestType(request),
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
    // Phần phát sinh đã duyệt (gồm linh kiện mua ngoài) nằm trong quotation_total.
    supplemental_total: supplementalTotal,
    external_purchase_total: externalPurchaseTotal,
    tier_code: request.customer_tier_code ?? null,
    tier_part_discount_percent: money(request.tier_part_discount_percent),
    tier_part_discount_amount: tierPart,
    voucher_code: request.voucher_code_snapshot ?? null,
    voucher_discount_amount: voucher,
    late_discount_amount: late,
    amount_due: amount,
  };
}
