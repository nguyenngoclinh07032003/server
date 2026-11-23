import { env } from '../../config/env.js';
import { LOYALTY_TIERS, REVIEW_BONUS_POINTS } from '../../shared/constants/loyalty.js';
import { TECH_POLICY, LATE_VOUCHER_PREFIX, RELEASE_VOUCHER_PREFIX } from '../technician-jobs/technician-jobs.policy.js';
import { MAX_SLOT_MS } from '../customer-requests/customer-requests.validator.js';

// MIN_MS: hằng số đổi 1 phút = 60.000 ms để quy đổi các giá trị thời gian từ ms sang phút/giờ.
const MIN_MS = 60 * 1000;

// Quy tắc tích điểm, đúng như formulas.pointsForCompletedOrder: floor(tiền phải trả / 10.000), tối thiểu 1, đơn bảo hành 0.
// Test app-config.test.js đối chiếu số này với công thức thật để không lệch.
export const POINTS_EARN_RULE = Object.freeze({ vnd_per_point: 10000, min_points_per_order: 1, warranty_orders_earn_points: false });
// Số phút trễ tối đa được tính (assessLateness cắt ở 60).
export const LATE_MAX_COUNTED_MINUTES = 60;

/**
 * Chính sách hệ thống mà app cần hiển thị, lấy đúng giá trị backend đang áp dụng (không có dữ liệu cá nhân hay bí mật).
 * Không có bảng riêng: giá trị nằm ở biến môi trường và hằng số của từng phân hệ, gom lại ở đây.
 */
// createAppConfigService: tạo service đọc cấu hình công khai; lấy biến config (mặc định là env).
export function createAppConfigService({ config = env } = {}) {
  return {
    // Gom cấu hình công khai: phí kiểm tra, khung giờ, check-in, mức trễ, giới hạn của thợ, quy tắc điểm và hạng.
    getPublicConfig() {
      return {
        currency: 'VND',
        booking: {
          inspection_fee_vnd: config.INSPECTION_FEE_VND,
          max_time_window_hours: MAX_SLOT_MS / (60 * MIN_MS),
        },
        check_in: {
          radius_m: config.CHECKIN_RADIUS_M,
          gps_accuracy_cap_m: TECH_POLICY.checkInAccuracyCapM,
        },
        lateness: {
          counted_from: 'Cuối khung giờ hẹn (không có cuối khung: đầu khung + 60 phút)',
          max_counted_minutes: LATE_MAX_COUNTED_MINUTES,
          tiers: [
            { tier: 'ok', max_minutes: TECH_POLICY.lateGraceMin, voucher_prefix: null },
            { tier: 'soft', max_minutes: TECH_POLICY.lateMidMin, voucher_prefix: null },
            { tier: 'mid', max_minutes: TECH_POLICY.lateSevereMin, voucher_prefix: LATE_VOUCHER_PREFIX.mid },
            { tier: 'severe', max_minutes: null, voucher_prefix: LATE_VOUCHER_PREFIX.severe },
          ],
        },
        technician: {
          max_active_jobs: TECH_POLICY.maxActiveJobs,
          free_release_minutes: TECH_POLICY.freeCancelMs / MIN_MS,
          near_slot_minutes: TECH_POLICY.nearSlotMs / MIN_MS,
          release_voucher_prefix: { on_the_way: RELEASE_VOUCHER_PREFIX.ONWAY, near_slot: RELEASE_VOUCHER_PREFIX.NEAR },
        },
        loyalty: {
          earn: POINTS_EARN_RULE,
          review_bonus_points: REVIEW_BONUS_POINTS,
          tiers: LOYALTY_TIERS.map((t) => ({ ...t })),
        },
      };
    },
  };
}
