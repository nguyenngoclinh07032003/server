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

// Ném 501 FORMULA_NOT_IMPLEMENTED cho công thức chưa được người viết.
export function notImplemented(name) {
  throw new AppError(501, 'FORMULA_NOT_IMPLEMENTED',
    `Formula "${name}" is not implemented yet (backend/src/shared/pricing/formulas.js).`);
}

// Đúng khi lỗi là do công thức chưa được viết (service dùng để bỏ qua bước phụ như cộng điểm).
export function isFormulaNotImplemented(error) {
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
  const goods = lines.reduce((sum, x) => sum + (num(x.list_price) || num(x.price)) * num(x.qty), 0);
  const productDiscount = lines.reduce((sum, x) => sum + ((num(x.list_price) || num(x.price)) - num(x.price)) * num(x.qty), 0);
  return { goods_amount: goods, product_discount_amount: productDiscount };
}

/**
 * 2. Giảm giá combo nhiều máy: từ 2 máy giảm 5% (tối đa 50.000đ), từ 3 máy giảm 10% (tối đa 120.000đ).
 * App: appmobile/src/constants/data.js (comboDiscountFor)
 * Nhãn "Gói gộp ..." theo chữ của app (27/11/2026, trước đây "Combo ..."); chỉ đổi chữ, số tiền giữ nguyên.
 * Nhãn được chụp vào service_request.combo_label lúc đặt: đơn cũ vẫn giữ chữ "Combo ...".
 * @param {Array<{price:number, qty:number}>} lines
 * @returns {{ amount:number, label:string|null }}
 */
export function comboDiscount(lines) {
  const totalQty = lines.reduce((s, it) => s + num(it.qty), 0);
  if (totalQty < 2) return { amount: 0, label: null };
  const sub = lines.reduce((s, it) => s + num(it.price) * num(it.qty), 0);
  if (totalQty === 2) {
    return { amount: Math.min(50000, Math.round(sub * 0.05)), label: 'Gói gộp 2 thiết bị (-5%)' };
  }
  return { amount: Math.min(120000, Math.round(sub * 0.1)), label: `Gói gộp ${totalQty} thiết bị (-10%)` };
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
  if (!voucher) return 0;
  const min = num(voucher.min_order_amount);
  const discount = num(voucher.discount_amount);
  const percent = num(voucher.discount_percent);
  const max = num(voucher.max_discount_amount);
  if (min && subtotal < min) return 0;
  if (discount) return Math.min(discount, subtotal);
  if (percent) return Math.min(Math.round((subtotal * percent) / 100), max || Infinity);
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
  const pct = num(percent);
  if (!pct || !materialLines?.length) return 0;
  const partsSum = materialLines.reduce((sum, l) => sum + num(l.unit_price) * num(l.quantity), 0);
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
  const pct = num(percent);
  if (!pct) return 0;
  const raw = Math.round(Math.max(0, num(baseAmount)) * (pct / 100));
  const cap = max != null ? num(max) : (pct >= 50 ? 200000 : 100000);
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
  if (input.request_type === 'WARRANTY') return 0;
  if (input.cancelled) return num(input.inspection_fee);
  if (input.quotation_total != null) {
    const raw = num(input.quotation_total) - num(input.tier_part_discount) - num(input.voucher_discount) - num(input.late_discount);
    return Math.max(0, raw);
  }
  const base = Math.max(0, num(input.booked_amount) - num(input.voucher_discount));
  return Math.max(0, base - num(input.late_discount));
}

/**
 * 7. Điểm thưởng khi đơn hoàn thành: 10.000đ = 1 điểm, tối thiểu 1 điểm; đơn bảo hành không có điểm.
 * App: appmobile/src/context/AppContext.js:1708-1709 (completeJob)
 * @param {{ request_type:string, amount_due:number }} input
 * @returns {number}
 */
export function pointsForCompletedOrder(input) {
  if (input.request_type === 'WARRANTY') return 0;
  return Math.max(1, Math.floor(num(input.amount_due) / 10000));
}

/**
 * 8. Hoa hồng của thợ cho một đơn đã hoàn thành (hiện trên app thợ, màn "Hóa đơn" của việc).
 * Ghi chú AIAS: công thức tiền thuộc Mức 1. Cách tính dưới đây do nhóm chốt và được hội đồng thẩm định chấp thuận;
 * thân hàm được viết với hỗ trợ của AI theo yêu cầu của nhóm (04/12/2026) — cần khai báo trong AGENTS.md / báo cáo.
 * Quy tắc nhóm chốt (04/12/2026):
 *   - Hoa hồng = 15% (material_commission_percent) × TỔNG tiền các dịch vụ của đơn (giá × số lượng, cộng mọi dịch vụ);
 *     đơn 1 dịch vụ: 15% giá dịch vụ đó; đơn 2+ dịch vụ: 15% tổng tất cả dịch vụ.
 *   - Giá dịch vụ = giá lưu trong DB cho từng dịch vụ của đơn (service_request_service.selected_price = giá niêm yết
 *     lúc đặt), lấy TRƯỚC khi giảm giá (không trừ giảm giá sản phẩm / combo / voucher / hạng / đến muộn).
 *   - KHÔNG tính vật tư / linh kiện / các dòng khác của báo giá.
 *   - Đơn bảo hành (request_type 'WARRANTY') -> 0đ.
 *   - Làm tròn XUỐNG đến 1.000đ; kết quả >= 0.
 * Đầu vào (billing.service.getTechnicianBill gom sẵn):
 *   - services: [{ service_id, name, price, quantity }] — dịch vụ của đơn (service_request_service: selected_price, quantity)
 *   - items: dòng các báo giá APPROVED [{ item_type: 'SERVICE'|'MATERIAL'|'LABOR'|'OTHER', unit_price, quantity, is_external_purchase }]
 *   - labor_share_percent (70) và material_commission_percent (15): lấy từ TECHNICIAN_COMMISSION (shared/constants/loyalty.js)
 *   - request_type ('STANDARD' | 'WARRANTY'), amount_due: số tiền khách phải trả của đơn
 *   - assignment_role ('LEAD' | 'SUPPORT') và team_size: số thợ của lượt đến (chia hoa hồng cho đội, nếu nhóm quyết định chia)
 * @param {{ services:Array, items:Array, labor_share_percent:number, material_commission_percent:number,
 *           request_type:string, amount_due:number, assignment_role:string, team_size:number }} input
 * @returns {number} số tiền hoa hồng (đồng, số nguyên >= 0)
 */
export function technicianCommission(input) {
  // Bước 1: đơn bảo hành (khách không trả tiền, thợ sửa lại việc cũ) -> không có hoa hồng.
  if (input.request_type === 'WARRANTY') return 0;

  // Bước 2: cộng tiền TẤT CẢ dịch vụ của đơn = Σ (giá niêm yết lúc đặt × số lượng).
  //   - Đơn 1 dịch vụ hay nhiều dịch vụ đều đi qua cùng một phép cộng, không cần tách trường hợp.
  //   - Giá lấy TRƯỚC giảm giá (không trừ combo / voucher / giảm theo hạng / bồi thường đến muộn).
  //   - Chỉ đọc input.services; KHÔNG đọc input.items nên vật tư, linh kiện mua ngoài không được tính.
  //   - Giá hoặc số lượng rác / âm coi như 0, số lượng thiếu coi như 1 (an toàn cho dữ liệu cũ).
  const serviceTotal = (input.services ?? []).reduce((sum, service) => {
    const price = Math.max(0, num(service.price));
    const quantity = Math.max(1, num(service.quantity) || 1);
    return sum + price * quantity;
  }, 0);

  // Bước 3: nhân với tỷ lệ hoa hồng (15%, lấy từ TECHNICIAN_COMMISSION qua đầu vào — không viết cứng số 15).
  //   Nhân trước rồi mới chia 100 để giữ phép tính trên số nguyên lâu nhất (tránh sai số số thực).
  const percent = Math.max(0, num(input.material_commission_percent));
  const raw = (serviceTotal * percent) / 100;

  // Bước 4: làm tròn XUỐNG đến 1.000đ (vd. 49.999,95đ -> 49.000đ); không bao giờ âm.
  return Math.max(0, Math.floor(raw / 1000) * 1000);
}

// Gom để service nhận qua tham số (test có thể truyền bộ công thức giả).
// Object.freeze: khóa bộ công thức, không chỗ nào thay hàm tính tiền lúc đang chạy được.
export const formulas = Object.freeze({
  orderGoods, comboDiscount, voucherDiscount, tierPartDiscount, lateDiscount, amountDue, pointsForCompletedOrder,
  technicianCommission,
});
