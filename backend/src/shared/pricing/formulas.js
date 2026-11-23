// AppError: lỗi có mã HTTP + mã lỗi rõ ràng, error-handler chung đổi nó thành JSON trả cho app.
import { AppError } from '../utils/app-error.js';

// =============================================================================================
// CÔNG THỨC TIỀN & ĐIỂM — AIAS MỨC 1 (AGENTS.md §6).
//
// NGUỒN: thuật toán do thành viên nhóm (Linh) viết tay trong app mobile. File này CHUYỂN NGUYÊN VĂN
// từng phép tính của app sang backend để server là nơi tính tiền duy nhất (quyết định của nhóm,
// 09/11/2026). Việc chép sang có AI hỗ trợ (Claude Code) -> phải khai trong Bản tuyên bố sử dụng AI,
// và một thành viên nhóm đối chiếu lại từng hàm với dòng app ghi ở chú thích trước khi merge.
//
// Quy ước:
//   * Tiền là số đồng (VND). Đầu vào từ DB (DECIMAL) có thể là chuỗi -> ép Number trước khi tính.
//   * Hàm THUẦN: không đọc DB, không đọc giờ hệ thống, không ghi gì — cùng đầu vào luôn cùng kết quả.
//   * Muốn đổi luật tiền: đổi Ở CẢ app và file này (app vẫn hiển thị tạm trước khi có số từ server).
// =============================================================================================

// Ném lỗi 501 "chưa viết công thức" — chỗ giữ chỗ cho công thức chưa cài, để app nhận lỗi rõ ràng thay vì số sai.
export function notImplemented(name) {
  // 501 = máy chủ chưa hỗ trợ chức năng này; name = tên công thức còn thiếu.
  throw new AppError(501, 'FORMULA_NOT_IMPLEMENTED',
    `Formula "${name}" is not implemented yet (backend/src/shared/pricing/formulas.js).`);
}

// Đúng khi lỗi là do công thức chưa được viết (service dùng để bỏ qua bước phụ như cộng điểm).
export function isFormulaNotImplemented(error) {
  // Chỉ đúng khi là AppError mang mã FORMULA_NOT_IMPLEMENTED (lỗi khác vẫn phải báo bình thường).
  return error instanceof AppError && error.code === 'FORMULA_NOT_IMPLEMENTED';
}

// num: ép mọi giá trị về số; null / undefined / chuỗi không phải số -> 0 (tránh NaN làm hỏng tổng tiền).
const num = (v) => Number(v) || 0;

/**
 * 1. Tiền hàng và giảm giá sản phẩm của đơn lúc đặt.
 * App: appmobile/src/screens/booking/BookingScreens.js:439-440
 *   goods = Σ (oldPrice || price) × qty ;  productDiscount = Σ ((oldPrice || price) − price) × qty
 * @param {Array<{list_price:number, price:number, qty:number}>} lines  list_price = giá niêm yết (app: oldPrice)
 * @returns {{ goods_amount:number, product_discount_amount:number }}
 */
export function orderGoods(lines) {
  // goods: cộng (giá niêm yết, không có thì giá bán) × số lượng của mọi dòng = tiền hàng trước giảm giá.
  const goods = lines.reduce((sum, x) => sum + (num(x.list_price) || num(x.price)) * num(x.qty), 0);
  // productDiscount: cộng (giá niêm yết − giá bán) × số lượng = tổng tiền được giảm trên từng sản phẩm.
  const productDiscount = lines.reduce((sum, x) => sum + ((num(x.list_price) || num(x.price)) - num(x.price)) * num(x.qty), 0);
  // Trả 2 con số để lưu vào service_request và hiện trên app.
  return { goods_amount: goods, product_discount_amount: productDiscount };
}

/**
 * 2. Giảm giá combo nhiều máy: từ 2 máy giảm 5% (tối đa 50.000đ), từ 3 máy giảm 10% (tối đa 120.000đ).
 * App: appmobile/src/constants/data.js:711-724 (comboDiscountFor)
 * @param {Array<{price:number, qty:number}>} lines
 * @returns {{ amount:number, label:string|null }}
 */
export function comboDiscount(lines) {
  // totalQty: tổng số thiết bị trong đơn (cộng qty của mọi dòng).
  const totalQty = lines.reduce((s, it) => s + num(it.qty), 0);
  // Dưới 2 thiết bị -> không có combo, không có nhãn.
  if (totalQty < 2) return { amount: 0, label: null };
  // sub: tổng tiền theo giá bán (giá × số lượng) làm nền tính % combo.
  const sub = lines.reduce((s, it) => s + num(it.price) * num(it.qty), 0);
  // Đúng 2 thiết bị: giảm 5%, làm tròn, tối đa 50.000đ.
  if (totalQty === 2) {
    // label: dòng chữ app hiện trong phần tóm tắt tiền.
    return { amount: Math.min(50000, Math.round(sub * 0.05)), label: 'Combo 2 thiết bị (-5%)' };
  }
  // Từ 3 thiết bị: giảm 10%, làm tròn, tối đa 120.000đ.
  return { amount: Math.min(120000, Math.round(sub * 0.1)), label: `Combo ${totalQty} thiết bị (-10%)` };
}

/**
 * 3. Số tiền giảm của một voucher trên số tiền tạm tính.
 * App: appmobile/src/constants/data.js:478-484 (voucherDiscount)
 *   app voucher {min, discount, percent, max}  <->  DB hrmss.voucher {min_order_amount, discount_amount,
 *   discount_percent, max_discount_amount}
 * @param {object} voucher  dòng hrmss.voucher
 * @param {number} subtotal  tiền hàng − giảm giá sản phẩm − giảm combo
 * @returns {number}
 */
export function voucherDiscount(voucher, subtotal) {
  // Không dùng voucher -> giảm 0đ.
  if (!voucher) return 0;
  // min: giá trị đơn tối thiểu để được dùng voucher.
  const min = num(voucher.min_order_amount);
  // discount: số tiền giảm cố định (vd. giảm 30.000đ).
  const discount = num(voucher.discount_amount);
  // percent: phần trăm giảm (vd. 10%).
  const percent = num(voucher.discount_percent);
  // max: trần số tiền giảm khi giảm theo %.
  const max = num(voucher.max_discount_amount);
  // Có điều kiện tối thiểu mà đơn chưa đủ -> không được giảm.
  if (min && subtotal < min) return 0;
  // Voucher giảm tiền cố định: giảm đúng số đó nhưng không vượt quá tiền tạm tính.
  if (discount) return Math.min(discount, subtotal);
  // Voucher giảm %: tính % rồi làm tròn, không vượt trần (không có trần -> Infinity = không giới hạn).
  if (percent) return Math.min(Math.round((subtotal * percent) / 100), max || Infinity);
  // Voucher không có kiểu giảm nào -> 0đ.
  return 0;
}

/**
 * 4. Giảm giá vật tư/linh kiện theo hạng thành viên (Vàng −5%, Kim cương −10%).
 * App: appmobile/src/context/AppContext.js:80-87 (tierPartDiscountAmount; dòng type 'part' = item_type MATERIAL)
 * @param {Array<{unit_price:number, quantity:number}>} materialLines  dòng MATERIAL của báo giá đã duyệt
 * @param {number} percent  service_request.tier_part_discount_percent
 * @returns {number}
 */
export function tierPartDiscount(materialLines, percent) {
  // pct: % giảm của hạng đã chụp lúc đặt đơn.
  const pct = num(percent);
  // Hạng không được giảm, hoặc báo giá không có linh kiện -> 0đ.
  if (!pct || !materialLines?.length) return 0;
  // partsSum: tổng tiền linh kiện = Σ đơn giá × số lượng.
  const partsSum = materialLines.reduce((sum, l) => sum + num(l.unit_price) * num(l.quantity), 0);
  // Số tiền giảm = tổng linh kiện × % hạng, làm tròn về đồng.
  return Math.round((partsSum * pct) / 100);
}

/**
 * 5. Giảm giá bồi thường thợ đến muộn (theo %, có trần).
 * App: appmobile/src/context/AppContext.js:89-96 (lateDiscountAmount)
 *   nền = tổng báo giá nếu có, không thì tiền đã đặt; trần mặc định 200.000đ khi ≥ 50%, còn lại 100.000đ.
 * @param {number} baseAmount   tổng báo giá đã duyệt, hoặc tiền đã đặt (bill.js chọn đúng như app)
 * @param {number} percent      service_request.late_compensation_percent
 * @param {number|null} max     service_request.late_compensation_max (null = dùng trần mặc định)
 * @returns {number}
 */
export function lateDiscount(baseAmount, percent, max) {
  // pct: % bồi thường văn phòng đã ghi cho đơn.
  const pct = num(percent);
  // Không có bồi thường -> 0đ.
  if (!pct) return 0;
  // raw: số tiền bồi thường chưa áp trần = nền (không âm) × %, làm tròn.
  const raw = Math.round(Math.max(0, num(baseAmount)) * (pct / 100));
  // cap: trần bồi thường; đơn có trần riêng thì dùng, không thì 200.000đ (khi ≥ 50%) hoặc 100.000đ.
  const cap = max != null ? num(max) : (pct >= 50 ? 200000 : 100000);
  // Lấy số nhỏ hơn giữa số tính được và trần.
  return Math.min(raw, cap);
}

/**
 * 6. Số tiền khách phải trả cho đơn.
 * App: appmobile/src/context/AppContext.js:98-107 (orderTotal) và BookingScreens.js:441-444 (total lúc đặt)
 *   bảo hành -> 0; đơn hủy -> phí kiểm tra; có báo giá -> báo giá − giảm theo hạng − voucher − đến muộn;
 *   chưa có báo giá -> (tiền đã đặt − voucher) − đến muộn. Không bao giờ âm.
 * @param {{ request_type:string, cancelled:boolean, inspection_fee:number, booked_amount:number,
 *           quotation_total:number|null, tier_part_discount:number, voucher_discount:number, late_discount:number }} input
 * @returns {number}
 */
export function amountDue(input) {
  // Đơn bảo hành: khách không phải trả gì.
  if (input.request_type === 'WARRANTY') return 0;
  // Đơn đã hủy: chỉ thu phí kiểm tra (có thể là 0).
  if (input.cancelled) return num(input.inspection_fee);
  // Đã có báo giá được duyệt: lấy tổng báo giá làm nền.
  if (input.quotation_total != null) {
    // raw: báo giá − giảm theo hạng − voucher − bồi thường đến muộn.
    const raw = num(input.quotation_total) - num(input.tier_part_discount) - num(input.voucher_discount) - num(input.late_discount);
    // Không bao giờ âm (giảm nhiều hơn tiền thì về 0).
    return Math.max(0, raw);
  }
  // Chưa có báo giá: base = tiền đã đặt − voucher (không âm).
  const base = Math.max(0, num(input.booked_amount) - num(input.voucher_discount));
  // Trừ tiếp bồi thường đến muộn, vẫn không âm.
  return Math.max(0, base - num(input.late_discount));
}

/**
 * 7. Điểm thưởng khi đơn hoàn thành: 10.000đ = 1 điểm, tối thiểu 1 điểm; đơn bảo hành không có điểm.
 * App: appmobile/src/context/AppContext.js:1708-1709 (completeJob)
 * @param {{ request_type:string, amount_due:number }} input
 * @returns {number}
 */
export function pointsForCompletedOrder(input) {
  // Đơn bảo hành (0đ) không được cộng điểm.
  if (input.request_type === 'WARRANTY') return 0;
  // Số điểm = số tiền phải trả chia 10.000, làm tròn xuống; ít nhất 1 điểm.
  return Math.max(1, Math.floor(num(input.amount_due) / 10000));
}

// Gom để service nhận qua tham số (test có thể truyền bộ công thức giả).
// Object.freeze: khóa bộ công thức, không chỗ nào thay hàm tính tiền lúc đang chạy được.
export const formulas = Object.freeze({
  // 7 công thức ở trên; billing.service và bill.js gọi qua object này.
  orderGoods, comboDiscount, voucherDiscount, tierPartDiscount, lateDiscount, amountDue, pointsForCompletedOrder,
});
