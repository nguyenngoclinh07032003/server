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
  // priced: chuẩn hóa từng dòng dịch vụ; lúc đặt chưa có giá niêm yết riêng nên list_price = price.
  const priced = lines.map((l) => ({ list_price: money(l.price), price: money(l.price), qty: Number(l.qty) }));
  // goods: tiền hàng + giảm giá sản phẩm (công thức 1).
  const goods = formulas.orderGoods(priced);
  // combo: giảm giá khi đặt từ 2 thiết bị trở lên (công thức 2).
  const combo = formulas.comboDiscount(priced);
  // App (BookingScreens.js:442): subtotal = max(0, goods − productDiscount − combo).
  const subtotal = Math.max(0, money(goods.goods_amount) - money(goods.product_discount_amount) - money(combo.amount));
  // voucherAmount: có voucher thì tính số tiền giảm trên subtotal (công thức 3), không thì 0.
  const voucherAmount = voucher ? formulas.voucherDiscount(voucher, subtotal) : 0;
  // estimated: tổng tạm tính lúc đặt = công thức 6 với đơn thường, chưa hủy, chưa có báo giá, chưa giảm hạng / đến muộn.
  const estimated = formulas.amountDue({
    request_type: 'STANDARD', cancelled: false, inspection_fee: 0, booked_amount: subtotal, quotation_total: null,
    tier_part_discount: 0, voucher_discount: voucherAmount, late_discount: 0,
  });
  // Trả các con số để service lưu vào cột tiền của service_request và gửi cho app hiện ở bước xác nhận đặt.
  return {
    // Tiền hàng trước giảm giá.
    goods_amount: money(goods.goods_amount),
    // Tổng giảm giá sản phẩm.
    product_discount_amount: money(goods.product_discount_amount),
    // Tiền giảm combo và nhãn combo (null nếu không có).
    combo_discount_amount: money(combo.amount),
    combo_label: combo.label ?? null,
    // Tiền giảm của voucher.
    voucher_discount_amount: voucherAmount,
    // Tổng tạm tính khách thấy lúc đặt.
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
// Đơn bảo hành bị xác định ngoài bảo hành (out_of_warranty_at) tính tiền như đơn thường (app: kind 'repair').
// Còn lại giữ nguyên loại đơn; thiếu thông tin thì coi là đơn thường (STANDARD).
export const effectiveRequestType = (request) => (request?.out_of_warranty_at ? 'STANDARD' : (request?.request_type ?? 'STANDARD'));

// Đơn đã hủy (CANCELLED_BY_CUSTOMER / CANCELLED_BY_STAFF).
// Kiểm tra trạng thái có bắt đầu bằng "CANCELLED" không; thiếu trạng thái -> chuỗi rỗng -> false.
export const isCancelled = (request) => String(request?.request_status ?? '').startsWith('CANCELLED');

// buildBill: dựng hóa đơn đầy đủ của một đơn; billing.service gọi mỗi khi cần số tiền phải trả
// (vd. GET /customer/requests/:id/bill của app khách, /technician/jobs/:id/bill của app thợ).
export function buildBill(formulas, { request, quotations = [], inspectionFee = 0 }) {
  // approved: chỉ tính các báo giá khách đã đồng ý.
  const approved = quotations.filter((q) => q.quotation_status === 'APPROVED');
  // items: gộp mọi dòng (công, vật tư...) của các báo giá đã duyệt thành một mảng.
  const items = approved.flatMap((q) => q.items ?? []);
  // hasQuote: đơn đã có ít nhất một báo giá được duyệt chưa.
  const hasQuote = approved.length > 0;
  // materialLines: các dòng vật tư / linh kiện (để tính giảm giá theo hạng).
  const materialLines = items.filter((i) => i.item_type === 'MATERIAL');

  // goods, productDiscount, combo: các số tiền đã chốt lúc đặt đơn (đọc từ service_request).
  const goods = money(request.goods_amount);
  const productDiscount = money(request.product_discount_amount);
  const combo = money(request.combo_discount_amount);
  // App (AppContext.js:76 bookedValue): max(0, goods − productDiscount − combo).
  const booked = Math.max(0, goods - productDiscount - combo);

  // Báo giá ban đầu (INITIAL, trước khi thợ đi) thay tiền đã đặt (sau giảm giá dịch vụ + combo);
  // báo giá phát sinh (SUPPLEMENTAL: sửa thêm, linh kiện mua ngoài...) CỘNG THÊM vào tiền dịch vụ / báo giá ban đầu.
  // sum: cộng total_amount của một danh sách báo giá.
  const sum = (list) => list.reduce((s, q) => s + money(q.total_amount), 0);
  // initial: các báo giá đã duyệt KHÔNG phải phát sinh (báo giá ban đầu).
  const initial = approved.filter((q) => q.quotation_type !== 'SUPPLEMENTAL');
  // supplementalTotal: tổng tiền các báo giá phát sinh đã duyệt.
  const supplementalTotal = sum(approved.filter((q) => q.quotation_type === 'SUPPLEMENTAL'));
  // initialBase: có báo giá ban đầu thì lấy tổng của nó trừ giảm giá sản phẩm + combo (không âm); không có thì dùng tiền đã đặt.
  const initialBase = initial.length ? Math.max(0, sum(initial) - productDiscount - combo) : booked;
  // quotationTotal: tổng báo giá = phần ban đầu + phần phát sinh; chưa có báo giá nào -> null.
  const quotationTotal = hasQuote ? initialBase + supplementalTotal : null;
  // externalPurchaseTotal: tổng tiền linh kiện thợ mua ngoài (chỉ để hiển thị, đã nằm trong quotationTotal).
  const externalPurchaseTotal = items.filter((i) => i.is_external_purchase)
    .reduce((s, i) => s + money(i.unit_price) * Number(i.quantity), 0);
  // voucher: số tiền voucher đã chốt lúc đặt.
  const voucher = money(request.voucher_discount_amount);
  // cancelled: đơn đã bị hủy chưa (hủy thì chỉ thu phí kiểm tra).
  const cancelled = isCancelled(request);

  // tierPart: giảm giá linh kiện theo hạng (công thức 4); chỉ có khi đã có báo giá, vì linh kiện nằm trong báo giá.
  const tierPart = hasQuote
    ? formulas.tierPartDiscount(materialLines, money(request.tier_part_discount_percent))
    : 0;
  // late: tiền bồi thường thợ đến muộn (công thức 5) nếu đơn có % bồi thường, không thì 0.
  const late = Number(request.late_compensation_percent) > 0
    ? // Như app (lateDiscountAmount): nền = tổng báo giá nếu có, không thì tiền đã đặt.
        formulas.lateDiscount(hasQuote ? quotationTotal : booked,
        money(request.late_compensation_percent),
        request.late_compensation_max == null ? null : money(request.late_compensation_max))
    : 0;

  // amount: số tiền cuối cùng khách phải trả (công thức 6).
  const amount = formulas.amountDue({
    // Loại đơn sau khi xét "ngoài bảo hành".
    request_type: effectiveRequestType(request),
    cancelled,
    // Phí kiểm tra (chỉ dùng khi đơn đã hủy).
    inspection_fee: money(inspectionFee),
    booked_amount: booked,
    quotation_total: quotationTotal,
    tier_part_discount: tierPart,
    voucher_discount: voucher,
    late_discount: late,
  });

  // Trả hóa đơn chi tiết; app hiện từng dòng (tiền hàng, giảm giá, combo, voucher, hạng, đến muộn, tổng phải trả).
  return {
    // Tiền đã chốt lúc đặt.
    goods_amount: goods,
    product_discount_amount: productDiscount,
    combo_discount_amount: combo,
    combo_label: request.combo_label ?? null,
    booked_amount: booked,
    // Tổng báo giá đã duyệt (null nếu chưa có báo giá).
    quotation_total: quotationTotal,
    // Phần phát sinh đã duyệt (gồm linh kiện mua ngoài) nằm trong quotation_total.
    supplemental_total: supplementalTotal,
    external_purchase_total: externalPurchaseTotal,
    // Hạng khách lúc đặt và tiền giảm linh kiện theo hạng.
    tier_code: request.customer_tier_code ?? null,
    tier_part_discount_percent: money(request.tier_part_discount_percent),
    tier_part_discount_amount: tierPart,
    // Mã voucher đã dùng (chụp lại lúc đặt) và tiền giảm.
    voucher_code: request.voucher_code_snapshot ?? null,
    voucher_discount_amount: voucher,
    // Tiền bồi thường đến muộn.
    late_discount_amount: late,
    // Số tiền khách phải trả.
    amount_due: amount,
  };
}
