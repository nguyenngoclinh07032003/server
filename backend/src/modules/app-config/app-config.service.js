// env: biến môi trường (INSPECTION_FEE_VND, CHECKIN_RADIUS_M...) dùng làm nguồn cấu hình mặc định.
import { env } from '../../config/env.js';
// LOYALTY_TIERS, REVIEW_BONUS_POINTS: danh sách hạng thành viên và điểm thưởng khi đánh giá đơn.
import { LOYALTY_TIERS, REVIEW_BONUS_POINTS } from '../../shared/constants/loyalty.js';
// TECH_POLICY và tiền tố mã voucher bồi thường trễ / hủy việc của thợ.
import { TECH_POLICY, LATE_VOUCHER_PREFIX, RELEASE_VOUCHER_PREFIX } from '../technician-jobs/technician-jobs.policy.js';
// MAX_SLOT_MS: độ rộng tối đa (ms) của khung giờ hẹn mà khách được phép chọn.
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
    // getPublicConfig: gom các thông số đặt lịch, check-in GPS, quy định trễ hẹn, giới hạn việc thợ và điểm thưởng trả cho app.
    getPublicConfig() {
      return {
        currency: 'VND',
        // Cấu hình đặt lịch: lấy phí kiểm tra từ config.INSPECTION_FEE_VND và đổi MAX_SLOT_MS sang giờ.
        booking: {
          inspection_fee_vnd: config.INSPECTION_FEE_VND,
          max_time_window_hours: MAX_SLOT_MS / (60 * MIN_MS),
        },
        // Cấu hình check-in GPS: bán kính hợp lệ (config.CHECKIN_RADIUS_M) và ngưỡng sai số GPS tối đa (TECH_POLICY).
        check_in: {
          radius_m: config.CHECKIN_RADIUS_M,
          gps_accuracy_cap_m: TECH_POLICY.checkInAccuracyCapM,
        },
        // Cấu hình các mốc trễ hẹn và tiền tố voucher bồi thường lấy từ TECH_POLICY & LATE_VOUCHER_PREFIX.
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
        // Cấu hình giới hạn thợ: số việc đang chạy tối đa, thời gian nhả việc miễn phạt và tiền tố voucher bồi thường.
        technician: {
          max_active_jobs: TECH_POLICY.maxActiveJobs,
          free_release_minutes: TECH_POLICY.freeCancelMs / MIN_MS,
          near_slot_minutes: TECH_POLICY.nearSlotMs / MIN_MS,
          release_voucher_prefix: { on_the_way: RELEASE_VOUCHER_PREFIX.ONWAY, near_slot: RELEASE_VOUCHER_PREFIX.NEAR },
        },
        // Cấu hình điểm thưởng & sao chép danh sách hạng LOYALTY_TIERS để tránh bị sửa trực tiếp hằng số gốc.
        loyalty: {
          earn: POINTS_EARN_RULE,
          review_bonus_points: REVIEW_BONUS_POINTS,
          tiers: LOYALTY_TIERS.map((t) => ({ ...t })),
        },
      };
    },
  };
}
