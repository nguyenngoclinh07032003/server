import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { isoWeekday, vnDate } from '../attendance/attendance.policy.js';
import { createHolidaysRepository } from './holidays.repository.js';
import { bookingWindowViolation } from './booking-window.policy.js';
import { addDaysYmd, ymdOf } from '../../shared/utils/vn-date.js';
import { createHolidaySchema, holidayDateParams, holidayRangeSchema } from './holidays.validator.js';

const log = logger.child('Holidays');

/**
 * Ngày không làm việc (giờ VN): Chủ nhật hoặc ngày lễ trong bảng public_holiday.
 * Dùng cho: chặn khách đặt lịch, lịch ca NVVP (nghỉ), chặn NVVP vào ca.
 * Trả { day, reason: 'SUNDAY' | 'HOLIDAY', holidayName } hoặc null nếu là ngày làm việc.
 */
export function createWorkingDays(repository = createHolidaysRepository) {
  return (client) => {
    const repo = repository(client);
    const ops = {
      // Lý do ngày `day` ('YYYY-MM-DD') không làm việc; null = ngày làm việc.
      async nonWorking(day) {
        if (isoWeekday(day) === 7) return { day, reason: 'SUNDAY', holidayName: null };
        const holiday = await repo.find(day);
        return holiday ? { day, reason: 'HOLIDAY', holidayName: holiday.holiday_name } : null;
      },

      // Chặn đặt lịch vào Chủ nhật / ngày lễ (ngày theo giờ VN của thời điểm `at`).
      // allowOverride = true: văn phòng chủ động vượt luật (việc gấp) -> không chặn.
      async assertBookable(at, { allowOverride = false, field = 'preferred_time' } = {}) {
        if (!at || allowOverride) return;
        const blocked = await ops.nonWorking(vnDate(new Date(at)));
        if (!blocked) return;
        throw new AppError(400, 'NON_WORKING_DAY', 'Appointments cannot be scheduled on Sundays or public holidays.',
          [{ field, message: blocked.reason === 'SUNDAY' ? 'SUNDAY' : `HOLIDAY:${blocked.holidayName}` }]);
      },

      // Chặn giờ hẹn ngoài khung nhận lịch (booking-window.policy.js): đặt trước < 45 phút, ngoài 08:00–20:00 VN,
      // quá 7 ngày. allowOverride = true: văn phòng chủ động vượt luật -> không chặn. errors[0].message = lý do.
      async assertBookingWindow(at, { allowOverride = false, field = 'preferred_time', now = new Date() } = {}) {
        if (!at || allowOverride) return;
        const reason = bookingWindowViolation(at, now);
        if (!reason) return;
        throw new AppError(400, 'OUTSIDE_BOOKING_WINDOW',
          'Appointments must start 08:00-20:00 (Vietnam time), at least 45 minutes from now and within 7 days.',
          [{ field, message: reason }]);
      },

      // Một giờ hẹn mới (đặt đơn, đổi giờ, đơn KP-, tái khám): Chủ nhật / ngày lễ trước, rồi khung nhận lịch.
      // Gọi qua this để test thay riêng từng luật được ({ ...workingDays(client), assertBookingWindow() {} }).
      async assertSchedulable(at, { allowNonWorkingDay = false, allowOutsideWindow = false, field = 'preferred_time', now } = {}) {
        await this.assertBookable(at, { allowOverride: allowNonWorkingDay, field });
        await this.assertBookingWindow(at, { allowOverride: allowOutsideWindow, field, ...(now ? { now } : {}) });
      },

      // Tập ngày nghỉ (Chủ nhật + ngày lễ, 'YYYY-MM-DD') trong khoảng [from, to]: một câu truy vấn cho cả khoảng.
      async closedDays(from, to) {
        const closed = new Set((await repo.list({ from, to })).map((h) => ymdOf(h.holiday_date)));
        for (let day = from; day <= to; day = addDaysYmd(day, 1)) if (isoWeekday(day) === 7) closed.add(day);
        return closed;
      },
    };
    return ops;
  };
}

// Mặc định nối DB thật; noopWorkingDays dùng khi service chạy với repository giả (test) — không chặn ngày / giờ nào.
export const defaultWorkingDays = createWorkingDays();
export const noopWorkingDays = () => ({
  async nonWorking() { return null; }, async assertBookable() {}, async assertBookingWindow() {},
  async assertSchedulable() {}, async closedDays() { return new Set(); },
});

// API ngày lễ: xem (công khai / văn phòng), thêm, xóa (quyền cấu hình chấm công).
export function createHolidaysService({ transaction = withTransaction, repository = createHolidaysRepository } = {}) {
  const base = createBaseService({ transaction, repository });
  return {
    // GET /config/holidays, GET /attendance/holidays?from&to — tối đa 400 ngày; kèm luật Chủ nhật để app tô lịch.
    async list(query) {
      const q = base.parseQuery(holidayRangeSchema, query);
      const rows = await repository().list(q);
      return {
        from: q.from, to: q.to, sundays_closed: true,
        holidays: rows.map((r) => ({ date: r.holiday_date, name: r.holiday_name })),
      };
    },

    // POST /attendance/holidays — thêm ngày lễ; ngày đã có -> 409.
    // Lưu ý: không đụng tới đơn / lịch đã đặt sẵn vào ngày đó (văn phòng tự xử lý).
    async create(actorId, input) {
      const data = parseOrThrow(createHolidaySchema, input ?? {}, 'Invalid holiday.');
      const inserted = await base.inTransaction((repo) => repo.insert({ day: data.date, name: sanitizeRichText(data.name), createdBy: actorId }));
      if (!inserted) throw new AppError(409, 'HOLIDAY_EXISTS', 'This date is already a public holiday.');
      log.operation('CREATE', 'public_holiday', { holidayDate: data.date });
      return { date: data.date, name: sanitizeRichText(data.name) };
    },

    // DELETE /attendance/holidays/:date
    async remove(rawDate) {
      const { date } = parseOrThrow(holidayDateParams, { date: String(rawDate ?? '') }, 'Invalid date.', 'params');
      base.orNotFound(await base.inTransaction((repo) => repo.remove(date)), 'HOLIDAY_NOT_FOUND', 'Public holiday not found.');
      log.operation('DELETE', 'public_holiday', { holidayDate: date });
      return null;
    },
  };
}
