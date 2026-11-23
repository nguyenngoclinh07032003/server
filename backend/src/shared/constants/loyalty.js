// Hạng thành viên và tỷ lệ thu nhập thợ: cố định theo app (appmobile/src/constants/data.js TIERS,
// appmobile/src/screens/tech/TechScreens.js techIncomeBreakdown). Thay cho 2 bảng loyalty_tier và commission_policy.
// Đổi số ở đây thì phải đổi cùng lúc bên app.
// Nơi dùng: loyalty.service (màn "Điểm & hạng" của app), customer-requests (chụp hạng lúc đặt đơn), app-config (gửi bảng hạng cho app).

// min = điểm tích lũy trọn đời tối thiểu (customer.lifetime_points). Sắp xếp tăng dần.
// Mỗi hạng: tier_code = mã lưu DB, tier_name = tên hiện trên app, min_lifetime_points = điểm tối thiểu để lên hạng,
// warranty_days = số ngày bảo hành đơn được hưởng, part_discount_percent = % giảm giá linh kiện/vật tư.
export const LOYALTY_TIERS = Object.freeze([
  // Hạng mặc định khi mới đăng ký (0 điểm): bảo hành 60 ngày, không giảm linh kiện.
  Object.freeze({ tier_code: 'member', tier_name: 'Thành viên', min_lifetime_points: 0, warranty_days: 60, part_discount_percent: 0 }),
  // Hạng Bạc từ 200 điểm: bảo hành dài hơn (75 ngày), chưa giảm linh kiện.
  Object.freeze({ tier_code: 'silver', tier_name: 'Bạc', min_lifetime_points: 200, warranty_days: 75, part_discount_percent: 0 }),
  // Hạng Vàng từ 500 điểm: bảo hành 90 ngày, giảm 5% tiền linh kiện.
  Object.freeze({ tier_code: 'gold', tier_name: 'Vàng', min_lifetime_points: 500, warranty_days: 90, part_discount_percent: 5 }),
  // Hạng Kim cương từ 1000 điểm: bảo hành 120 ngày, giảm 10% tiền linh kiện.
  Object.freeze({ tier_code: 'diamond', tier_name: 'Kim cương', min_lifetime_points: 1000, warranty_days: 120, part_discount_percent: 10 }),
]);

// Hạng cao nhất mà số điểm trọn đời đã đạt (điểm âm/không hợp lệ -> hạng thấp nhất).
export function tierForPoints(lifetimePoints) {
  // points: ép điểm về số (DB có thể trả chuỗi); không phải số -> 0; số âm -> 0.
  const points = Math.max(0, Number(lifetimePoints) || 0);
  // current: bắt đầu từ hạng thấp nhất (Thành viên), rồi nâng dần.
  let current = LOYALTY_TIERS[0];
  // Duyệt từ hạng thấp lên cao: đủ điểm hạng nào thì ghi nhận hạng đó -> cuối vòng là hạng cao nhất đạt được.
  for (const tier of LOYALTY_TIERS) if (points >= tier.min_lifetime_points) current = tier;
  // Trả nguyên object hạng (mã, tên, số ngày bảo hành, % giảm linh kiện).
  return current;
}

// Tên hạng theo mã (đơn chụp mã hạng lúc đặt: service_request.customer_tier_code). Mã lạ / null -> null.
// Dùng ở mapper để app hiện "Hạng Vàng" thay vì mã "gold" trên chi tiết đơn của khách và việc của thợ.
export const tierNameOf = (code) => LOYALTY_TIERS.find((tier) => tier.tier_code === code)?.tier_name ?? null;

// Hạng kế tiếp (null nếu đã ở hạng cao nhất).
// App dùng để hiện "còn bao nhiêu điểm nữa lên hạng".
export function nextTierForPoints(lifetimePoints) {
  // points: chuẩn hóa điểm giống tierForPoints (không âm, không NaN).
  const points = Math.max(0, Number(lifetimePoints) || 0);
  // Hạng đầu tiên cần nhiều điểm hơn số đang có chính là hạng kế tiếp; không có -> null.
  return LOYALTY_TIERS.find((tier) => tier.min_lifetime_points > points) ?? null;
}

// Điểm thưởng khi khách đánh giá đơn (app: rate() cộng 20 điểm). Mỗi đơn chỉ cộng 1 lần (ux_point_txn_once_per_request).
export const REVIEW_BONUS_POINTS = 20;

// Tỷ lệ thu nhập thợ (%): 70% phí nhân công, 15% hoa hồng vật tư kho.
// labor_share_percent = phần trăm tiền công thợ được hưởng; material_commission_percent = hoa hồng trên vật tư lấy từ kho.
// Hiện chưa file backend nào import hằng này (app tự tính phần thu nhập thợ).
export const TECHNICIAN_COMMISSION = Object.freeze({ labor_share_percent: 70, material_commission_percent: 15 });
