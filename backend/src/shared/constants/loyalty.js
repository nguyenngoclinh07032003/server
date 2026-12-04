// Hạng thành viên và tỷ lệ thu nhập thợ: cố định theo app (appmobile/src/constants/data.js TIERS,
// appmobile/src/screens/tech/TechScreens.js techIncomeBreakdown). Thay cho 2 bảng loyalty_tier và commission_policy.
// Đổi số ở đây thì phải đổi cùng lúc bên app.
// Nơi dùng: loyalty.service (màn "Điểm & hạng" của app), customer-requests (chụp hạng lúc đặt đơn), app-config (gửi bảng hạng cho app).

// min = điểm tích lũy trọn đời tối thiểu (customer.lifetime_points). Sắp xếp tăng dần.
// warranty_days của hạng = số ngày GIAI ĐOẠN 2 "hỗ trợ thành viên" (bảo hành 2 giai đoạn, tài liệu 26/11/2026:
// hạng thấp nhất 30 / Bạc 60 / Vàng 90 / Kim cương 120). Bảo hành miễn phí giai đoạn 1 vẫn lấy theo dịch vụ (warranty-policy.js).
export const LOYALTY_TIERS = Object.freeze([
  Object.freeze({ tier_code: 'member', tier_name: 'Thành viên', min_lifetime_points: 0, warranty_days: 30, part_discount_percent: 0 }),
  Object.freeze({ tier_code: 'silver', tier_name: 'Bạc', min_lifetime_points: 200, warranty_days: 60, part_discount_percent: 0 }),
  Object.freeze({ tier_code: 'gold', tier_name: 'Vàng', min_lifetime_points: 500, warranty_days: 90, part_discount_percent: 5 }),
  Object.freeze({ tier_code: 'diamond', tier_name: 'Kim cương', min_lifetime_points: 1000, warranty_days: 120, part_discount_percent: 10 }),
]);

// Hạng cao nhất mà số điểm trọn đời đã đạt (điểm âm/không hợp lệ -> hạng thấp nhất).
export function tierForPoints(lifetimePoints) {
  const points = Math.max(0, Number(lifetimePoints) || 0);
  let current = LOYALTY_TIERS[0];
  for (const tier of LOYALTY_TIERS) if (points >= tier.min_lifetime_points) current = tier;
  return current;
}

// Tên hạng theo mã (đơn chụp mã hạng lúc đặt: service_request.customer_tier_code). Mã lạ / null -> null.
// Dùng ở mapper để app hiện "Hạng Vàng" thay vì mã "gold" trên chi tiết đơn của khách và việc của thợ.
export const tierByCode = (code) => LOYALTY_TIERS.find((tier) => tier.tier_code === code) ?? null;
export const tierNameOf = (code) => tierByCode(code)?.tier_name ?? null;

// Hạng kế tiếp (null nếu đã ở hạng cao nhất).
// App dùng để hiện "còn bao nhiêu điểm nữa lên hạng".
export function nextTierForPoints(lifetimePoints) {
  const points = Math.max(0, Number(lifetimePoints) || 0);
  return LOYALTY_TIERS.find((tier) => tier.min_lifetime_points > points) ?? null;
}

// Điểm thưởng khi khách đánh giá đơn (app: rate() cộng 20 điểm). Mỗi đơn chỉ cộng 1 lần (ux_point_txn_once_per_request).
export const REVIEW_BONUS_POINTS = 20;

// Tỷ lệ thu nhập thợ (%): 70% phí nhân công, 15% hoa hồng vật tư kho.
// labor_share_percent = phần trăm tiền công thợ được hưởng; material_commission_percent = hoa hồng trên vật tư lấy từ kho.
// Dùng ở billing.service (khối commission của GET /technician/jobs/:id/bill); công thức tiền ở formulas.technicianCommission.
// Nhóm chốt 04/12/2026: hoa hồng thợ = 15% tổng tiền các dịch vụ của đơn (không tính vật tư); labor_share_percent chưa dùng.
export const TECHNICIAN_COMMISSION = Object.freeze({ labor_share_percent: 70, material_commission_percent: 15 });
