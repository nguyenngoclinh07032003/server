import { z } from 'zod';

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD.')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Invalid date.');

// Khoảng ngày xem ngày lễ: tối đa 400 ngày.
export const MAX_RANGE_DAYS = 400;
export const holidayRangeSchema = z.object({ from: isoDay, to: isoDay }).strict()
  .refine((q) => q.from <= q.to, { message: 'from must not be after to.', path: ['to'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= MAX_RANGE_DAYS,
    { message: `The range must be at most ${MAX_RANGE_DAYS} days.`, path: ['to'] });

export const createHolidaySchema = z.object({
  date: isoDay,
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(100, 'Name must be at most 100 characters.'),
}).strict();

export const holidayDateParams = z.object({ date: isoDay });
