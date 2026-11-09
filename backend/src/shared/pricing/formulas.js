import { AppError } from '../utils/app-error.js';

// =============================================================================================
// CÔNG THỨC TIỀN & ĐIỂM — AIAS MỨC 1 (AGENTS.md §6): THÀNH VIÊN NHÓM TỰ VIẾT 100%, KHÔNG DÙNG AI.
//
// File này chỉ khai báo tên hàm, đầu vào, đầu ra và chỉ chỗ app đang tính để đối chiếu.
// Thân hàm để trống có chủ đích: khi chưa viết, hàm ném 501 FORMULA_NOT_IMPLEMENTED và API báo rõ
// "chưa có công thức" thay vì trả một con số sai.
//
// Quy ước chung:
//   * Tiền là số nguyên đồng (VND), không âm. Đầu vào đã được service kiểm tra kiểu (số hữu hạn).
//   * Hàm THUẦN: không đọc DB, không đọc giờ hệ thống, không ghi gì — cùng đầu vào luôn cùng kết quả.
//   * Người viết thêm test cho từng hàm ở backend/test/pricing-formulas.test.js (tự viết, AIAS mức 1).
//   * Viết xong một hàm: xóa dòng `notImplemented(...)` của hàm đó.
// =============================================================================================

export function notImplemented(name) {
  throw new AppError(501, 'FORMULA_NOT_IMPLEMENTED',
    `Chưa có công thức "${name}" (backend/src/shared/pricing/formulas.js). Nhóm cần viết trước khi dùng chức năng này.`);
}

// Đúng khi lỗi là do công thức chưa được viết (service dùng để bỏ qua bước phụ như cộng điểm).
export function isFormulaNotImplemented(error) {
  return error instanceof AppError && error.code === 'FORMULA_NOT_IMPLEMENTED';
}

/**
 * 1. Tiền hàng và giảm giá sản phẩm của đơn lúc đặt.
 * App: appmobile/src/screens/booking/BookingScreens.js:439-444 (goods, productDiscount).
 * @param {Array<{list_price:number, price:number, qty:number}>} lines
 *        list_price = giá niêm yết (giá gạch ngang, nếu không có thì bằng price); price = giá bán; qty = số lượng.
 * @returns {{ goods_amount:number, product_discount_amount:number }}
 */
export function orderGoods(lines) {
  return notImplemented('orderGoods');
}

/**
 * 2. Giảm giá combo khi đặt nhiều dịch vụ.
 * App: appmobile/src/constants/data.js:711-724 (comboDiscountFor).
 * @param {Array<{price:number, qty:number}>} lines
 * @returns {{ amount:number, label:string|null }}  label hiển thị trên hóa đơn (null nếu không giảm).
 */
export function comboDiscount(lines) {
  return notImplemented('comboDiscount');
}

/**
 * 3. Số tiền giảm của một voucher trên số tiền tạm tính.
 * App: appmobile/src/constants/data.js:478-484 (voucherDiscount).
 * @param {{discount_amount:number|null, discount_percent:number|null, max_discount_amount:number|null,
 *          min_order_amount:number}} voucher  (đúng các cột bảng hrmss.voucher)
 * @param {number} subtotal  tiền hàng − giảm giá sản phẩm − giảm combo
 * @returns {number}
 */
export function voucherDiscount(voucher, subtotal) {
  return notImplemented('voucherDiscount');
}

/**
 * 4. Giảm giá linh kiện theo hạng thành viên (chỉ áp cho dòng vật tư của báo giá).
 * App: appmobile/src/context/AppContext.js:80-87.
 * @param {Array<{unit_price:number, quantity:number}>} materialLines  dòng MATERIAL của báo giá đã duyệt
 * @param {number} percent  service_request.tier_part_discount_percent (0..100)
 * @returns {number}
 */
export function tierPartDiscount(materialLines, percent) {
  return notImplemented('tierPartDiscount');
}

/**
 * 5. Giảm giá bồi thường thợ đến muộn (trừ trên tiền công).
 * App: appmobile/src/context/AppContext.js:89-96; mức % lấy từ technician-jobs.policy.js (assessLateness).
 * @param {number} laborAmount  tiền công (dòng SERVICE + LABOR của báo giá đã duyệt, hoặc tiền dịch vụ lúc đặt)
 * @param {number} percent      service_request.late_compensation_percent (0..100)
 * @param {number|null} max     service_request.late_compensation_max (null = không giới hạn)
 * @returns {number}
 */
export function lateDiscount(laborAmount, percent, max) {
  return notImplemented('lateDiscount');
}

/**
 * 6. Số tiền khách phải trả cho đơn.
 * App: appmobile/src/context/AppContext.js:98-107 (orderTotal).
 * @param {{
 *   request_type: 'STANDARD'|'WARRANTY',
 *   cancelled: boolean,            đơn đã hủy
 *   inspection_fee: number,        phí kiểm tra khi hủy/từ chối báo giá (env INSPECTION_FEE_VND)
 *   booked_amount: number,         goods − product_discount − combo_discount lúc đặt
 *   quotation_total: number|null,  tổng báo giá đã duyệt (null nếu chưa có)
 *   tier_part_discount: number,    kết quả hàm 4
 *   voucher_discount: number,      service_request.voucher_discount_amount (chốt lúc đặt)
 *   late_discount: number,         kết quả hàm 5
 * }} input
 * @returns {number}
 */
export function amountDue(input) {
  return notImplemented('amountDue');
}

/**
 * 7. Điểm thưởng khi đơn hoàn thành.
 * App: appmobile/src/context/AppContext.js:1708-1709.
 * @param {{ request_type: 'STANDARD'|'WARRANTY', amount_due: number }} input
 * @returns {number}  số nguyên ≥ 0 (0 = không cộng)
 */
export function pointsForCompletedOrder(input) {
  return notImplemented('pointsForCompletedOrder');
}

// Gom để service nhận qua tham số (test có thể truyền bộ công thức giả).
export const formulas = Object.freeze({
  orderGoods, comboDiscount, voucherDiscount, tierPartDiscount, lateDiscount, amountDue, pointsForCompletedOrder,
});
