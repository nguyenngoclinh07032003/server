import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseQuery } from '../../shared/utils/validation.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { vnYmd } from '../../shared/utils/vn-date.js';
import { STATUS_GROUPS } from '../office-requests/office-requests.validator.js';
import { createReportsRepository } from './reports.repository.js';
import { periodSchema, jobsQuerySchema, MAX_PERIOD_DAYS, DEFAULT_PERIOD_DAYS } from './reports.validator.js';
import { pageMeta } from '../../shared/utils/response.js';

const log = logger.child('Reports');

const DAY_MS = 24 * 60 * 60 * 1000;
// Ngày theo giờ Việt Nam của một thời điểm (ms), dạng YYYY-MM-DD.
export const vnDay = (ms) => vnYmd(new Date(ms));
// 00:00 giờ Việt Nam của một ngày -> mốc UTC (ms).
const vnMidnightUtc = (dayText) => Date.parse(`${dayText}T00:00:00+07:00`);
// Chuỗi UTC không múi giờ để so với cột TIMESTAMP WITHOUT TIME ZONE.
const utcText = (ms) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');

// Gom các trạng thái của đơn đang mở về nhóm của danh sách văn phòng (chờ thợ, đang làm, chờ thanh toán...).
const GROUP_OF = Object.fromEntries(Object.entries(STATUS_GROUPS).flatMap(([group, statuses]) => statuses.map((s) => [s, group])));
const OPEN_GROUPS = Object.keys(STATUS_GROUPS).filter((g) => !['COMPLETED', 'CANCELLED'].includes(g));

// Số đơn đang mở theo trạng thái -> { total, by_group } theo nhóm của danh sách văn phòng.
function groupOpen(rows) {
  const byGroup = Object.fromEntries(OPEN_GROUPS.map((g) => [g, 0]));
  for (const row of rows) {
    const group = GROUP_OF[row.status];
    if (group in byGroup) byGroup[group] += Number(row.count);
  }
  return { total: Object.values(byGroup).reduce((a, b) => a + b, 0), by_group: byGroup };
}

// Báo cáo vận hành cho Manager (chỉ đọc): tổng quan theo kỳ, tải việc của thợ, danh sách việc cần chú ý.
// Không tự tính tiền ở đây: revenue chỉ cộng final_bill_amount mà billing đã lưu (công thức tiền thuộc billing / shared/pricing).
export function createReportsService({ repository = createReportsRepository, now = () => Date.now() } = {}) {
  // from/to (ngày Việt Nam, gồm cả hai đầu) -> mốc UTC [from, to) cho truy vấn.
  // Thiếu to = hôm nay (giờ VN); thiếu from = lùi DEFAULT_PERIOD_DAYS ngày tính cả ngày to.
  function resolvePeriod(query) {
    const q = parseQuery(periodSchema, query, 'Invalid report period.');
    const to = q.to ?? vnDay(now());
    const from = q.from ?? vnDay(vnMidnightUtc(to) - (DEFAULT_PERIOD_DAYS - 1) * DAY_MS);
    const days = Math.round((vnMidnightUtc(to) - vnMidnightUtc(from)) / DAY_MS) + 1;
    if (days < 1) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid report period.', [{ field: 'from', message: 'from must not be after to.' }]);
    }
    if (days > MAX_PERIOD_DAYS) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid report period.',
        [{ field: 'to', message: `The period must not exceed ${MAX_PERIOD_DAYS} days.` }]);
    }
    return {
      label: { from, to, days },
      range: { from: utcText(vnMidnightUtc(from)), to: utcText(vnMidnightUtc(to) + DAY_MS) },
    };
  }

  return {
    // GET /reports/summary — tổng quan vận hành và thống kê đơn theo kỳ (SUC-114, 115, 116, 118).
    async summary(query) {
      const { label, range } = resolvePeriod(query);
      const repo = repository();
      const started = Date.now();
      const [created, statuses, closed, daily, open, revenueRows] = await Promise.all([
        repo.createdTotals(range), repo.statusBreakdown(range), repo.closedTotals(range), repo.daily(range), repo.openByStatus(),
        repo.revenue(range),
      ]);
      log.performance('report summary', Date.now() - started);

      const byDay = (rows) => new Map(rows.map((r) => [r.day, Number(r.count)]));
      const createdByDay = byDay(daily.created);
      const completedByDay = byDay(daily.completed);
      const revenueByDay = new Map(revenueRows.map((r) => [r.day, Number(r.amount)]));
      const series = [];
      const revenueDaily = [];
      for (let i = 0; i < label.days; i += 1) {
        const date = vnDay(vnMidnightUtc(label.from) + i * DAY_MS);
        series.push({ date, created: createdByDay.get(date) ?? 0, completed: completedByDay.get(date) ?? 0 });
        revenueDaily.push({ date, amount: revenueByDay.get(date) ?? 0 });
      }
      const sumOf = (key) => revenueRows.reduce((acc, r) => acc + Number(r[key]), 0);

      return {
        period: label,
        requests: {
          created: created.created,
          by_type: { STANDARD: created.standard, WARRANTY: created.warranty },
          by_source: { APP: created.source_app, HOTLINE: created.source_hotline, REWORK: created.source_rework },
          completed: closed.completed,
          cancelled: closed.cancelled,
        },
        // Đơn tạo trong kỳ, theo trạng thái hiện tại.
        status_breakdown: statuses.map((r) => ({ status: r.status, count: Number(r.count) })),
        // Đơn đang mở lúc gọi API (không phụ thuộc kỳ), theo nhóm trạng thái.
        open_now: groupOpen(open),
        daily: series,
        // Doanh thu = tổng số tiền cuối của hóa đơn các đơn hoàn tất trong kỳ (theo ngày hoàn tất, giờ VN).
        // orders_missing_amount: đơn hoàn tất trước khi có cột final_bill_amount (chưa backfill) nên không được cộng.
        revenue: {
          total: sumOf('amount'),
          orders_counted: sumOf('counted'),
          orders_missing_amount: sumOf('missing'),
          daily: revenueDaily,
        },
      };
    },

    // Đơn đang mở lúc này theo nhóm trạng thái (1 truy vấn nhẹ; dashboard của văn phòng).
    async openNow() {
      return groupOpen(await repository().openByStatus());
    },

    // GET /reports/technicians — tải việc và kết quả của từng thợ đang làm việc (SUC-032, 041, 117).
    async technicians(query) {
      const { label, range } = resolvePeriod(query);
      const rows = await repository().technicianStats(range);
      return {
        period: label,
        items: rows.map((r) => ({
          technician_id: toId(r.user_id),
          full_name: r.full_name,
          employee_code: r.employee_code ?? null,
          is_accepting_jobs: Boolean(r.accepting),
          active_jobs: Number(r.active_jobs),
          assigned: Number(r.assigned),
          completed: Number(r.completed),
          ended_early: Number(r.ended_early),
          late_arrivals: Number(r.late_arrivals),
          rating_average: r.rating_avg == null ? null : Math.round(Number(r.rating_avg) * 10) / 10,
          review_count: Number(r.review_count),
        })),
      };
    },

    // GET /reports/jobs — việc chờ xử lý / quá giờ hẹn / cần tái khám, lọc theo trạng thái và thợ (SUC-109 → 112).
    // Lưu ý: số phút trễ tính theo now() của DB (now_utc), không theo đồng hồ của server Node.
    // Chi tiết một việc (SUC-113): GET /office/requests/:id.
    async jobs(query) {
      const q = parseQuery(jobsQuerySchema, query);
      const period = q.from || q.to ? resolvePeriod({ from: q.from, to: q.to }).range : null;
      const { items, total } = await repository().listJobs({
        view: q.view, status: q.status ?? null, technicianId: q.technician_id ?? null,
        limit: q.limit, offset: (q.page - 1) * q.limit,
        ...(period && { period }),
      });
      return {
        view: q.view,
        items: items.map((r) => {
          const appointment = r.scheduled_start ?? r.preferred_time;
          const late = ['RECEIVED', 'ASSIGNED'].includes(r.request_status) && !r.arrived_at && appointment
            ? Math.floor((Date.parse(toIsoTimestamp(r.now_utc)) - Date.parse(toIsoTimestamp(appointment))) / 60000) : null;
          return {
            request_id: toId(r.request_id),
            request_code: r.request_code,
            request_status: r.request_status,
            request_type: r.request_type,
            request_source: r.request_source,
            contact_name: r.contact_name_snapshot,
            address_text: r.service_address_snapshot,
            preferred_time: toIsoTimestamp(r.preferred_time),
            preferred_time_end: toIsoTimestamp(r.preferred_time_end),
            appointment_start: toIsoTimestamp(appointment),
            // Số phút đã quá giờ hẹn mà thợ chưa check-in (null = không áp dụng / chưa tới giờ).
            overdue_minutes: late != null && late > 0 ? late : null,
            late_tier: r.late_tier ?? null,
            visit_status: r.visit_status ?? null,
            follow_up_reason: r.follow_up_reason ?? null,
            remaining_work: r.remaining_work ?? null,
            technician: r.technician_id == null ? null : {
              technician_id: toId(r.technician_id), full_name: r.technician_name, employee_code: r.technician_code ?? null,
            },
            travel_started_at: toIsoTimestamp(r.travel_started_at),
            arrived_at: toIsoTimestamp(r.arrived_at),
            created_at: toIsoTimestamp(r.created_at),
            updated_at: toIsoTimestamp(r.updated_at),
          };
        }),
        pagination: pageMeta(q, Number(total)),
      };
    },
  };
}
