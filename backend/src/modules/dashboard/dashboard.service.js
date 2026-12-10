import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { createReportsService, vnDay } from '../reports/reports.service.js';
import { createActivityLogService } from '../activity-logs/activity-log.service.js';
import { createDashboardRepository } from './dashboard.repository.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// Số liệu dashboard giống nhau với mọi người xem -> cache chung, mỗi khối tính lại tối đa 1 lần / 30 giây
// dù nhiều người cùng mở trang chủ.
const CACHE_TTL_MS = 30 * 1000;
const TOP = 5;

/**
 * Trang chủ web (GET /dashboard): trả các khối theo quyền của người xem, FE ẩn khối không có.
 *   report.read     -> operations (7 ngày gần nhất + hôm nay), technicians (top tải việc), overdue_jobs
 *   request.manage / request.read_all -> office_queue (hàng chờ văn phòng + số việc quá giờ hẹn)
 *   account.read    -> accounts (số tài khoản theo role / trạng thái), recent_activity (10 thao tác gần nhất)
 * Không có quyền nào -> blocks rỗng (vẫn 200).
 */
export function createDashboardService({
  reports = createReportsService(),
  activity = createActivityLogService(),
  repository = createDashboardRepository,
  now = () => Date.now(),
  ttlMs = CACHE_TTL_MS,
} = {}) {
  const cache = new Map();
  // Lưu Promise (không lưu kết quả) để các request cùng lúc dùng chung một lần truy vấn; lỗi thì không cache.
  function cached(key, load) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now()) return hit.value;
    const value = Promise.resolve().then(load);
    cache.set(key, { value, expiresAt: now() + ttlMs });
    value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
    return value;
  }

  // Kỳ 7 ngày gần nhất tính cả hôm nay (ngày theo giờ VN).
  const lastWeek = () => {
    const to = vnDay(now());
    return { from: vnDay(Date.parse(`${to}T00:00:00+07:00`) - 6 * DAY_MS), to };
  };
  // Việc quá giờ hẹn (top TOP), dùng chung cache cho khối overdue_jobs và office_queue.
  const overdue = () => cached('overdue', () => reports.jobs({ view: 'OVERDUE', limit: TOP }));

  // Khối vận hành: tổng quan 7 ngày, số liệu hôm nay (ngày cuối của chuỗi daily) và đơn đang mở.
  async function operationsBlock() {
    const s = await cached('summary', () => reports.summary(lastWeek()));
    return {
      period: s.period,
      today: s.daily[s.daily.length - 1] ?? null,
      last_7_days: s.requests,
      open_now: s.open_now,
      daily: s.daily,
      // Doanh thu hôm nay và 7 ngày (tổng hóa đơn đơn hoàn tất, xem reports.summary).
      revenue: s.revenue ? {
        today: s.revenue.daily[s.revenue.daily.length - 1]?.amount ?? 0,
        last_7_days: s.revenue.total,
        orders_missing_amount: s.revenue.orders_missing_amount,
      } : null,
    };
  }

  // Khối thợ: tổng số thợ đang làm việc và TOP thợ nhiều việc đang giữ nhất.
  async function technicianBlock() {
    const t = await cached('technicians', () => reports.technicians(lastWeek()));
    return { period: t.period, total: t.items.length, top_by_active_jobs: t.items.slice(0, TOP) };
  }

  // Khối việc quá giờ hẹn: tổng số + vài việc đầu danh sách.
  async function overdueBlock() {
    const o = await overdue();
    return { total: o.pagination.total, items: o.items };
  }

  // Khối hàng chờ văn phòng: số đơn đang mở theo nhóm trạng thái + số việc quá giờ hẹn.
  async function officeQueueBlock() {
    const [open, o] = await Promise.all([cached('openNow', () => reports.openNow()), overdue()]);
    const g = open.by_group;
    return {
      waiting_technician: g.WAITING_TECHNICIAN,
      in_service: g.IN_SERVICE,
      awaiting_payment: g.AWAITING_PAYMENT,
      awaiting_acceptance: g.AWAITING_ACCEPTANCE,
      warranty_review: g.WARRANTY_REVIEW,
      overdue: o.pagination.total,
    };
  }

  // Khối tài khoản: tổng số, theo role và theo trạng thái.
  async function accountsBlock() {
    const rows = await cached('accounts', () => repository().accountCounts());
    const byRole = {};
    const byStatus = {};
    let total = 0;
    for (const r of rows) {
      const n = Number(r.count);
      byRole[r.role_code] = (byRole[r.role_code] ?? 0) + n;
      byStatus[r.account_status] = (byStatus[r.account_status] ?? 0) + n;
      total += n;
    }
    return { total, by_role: byRole, by_status: byStatus };
  }

  return {
    // permissions: Set mã quyền của người xem (req.auth.permissions).
    // Lưu ý: các khối chạy song song bằng Promise.all — một khối lỗi thì cả API lỗi.
    async forViewer(permissions) {
      const can = (code) => permissions?.has(code);
      const jobs = {};
      if (can(PERMISSIONS.REPORT_READ)) {
        jobs.operations = operationsBlock();
        jobs.technicians = technicianBlock();
        jobs.overdue_jobs = overdueBlock();
      }
      if (OFFICE_WORK_PERMISSIONS.some(can)) jobs.office_queue = officeQueueBlock();
      if (can(PERMISSIONS.ACCOUNT_READ)) {
        jobs.accounts = accountsBlock();
        // Nhật ký lấy mới mỗi lần (1 LRANGE nhỏ), không cache.
        jobs.recent_activity = activity.list({ limit: 10 }).then((r) => r.items);
      }
      const keys = Object.keys(jobs);
      const values = await Promise.all(Object.values(jobs));
      return {
        generated_at: new Date(now()).toISOString(),
        blocks: Object.fromEntries(keys.map((k, i) => [k, values[i]])),
      };
    },
  };
}
