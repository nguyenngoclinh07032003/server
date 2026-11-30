import { z } from 'zod';
import { idParam, ymdDate } from '../../shared/utils/validation.js';

// Hợp đồng FE: frontend/src/pages/salaries (PROMPT_FE_CHAM_CONG_LUONG_V2.md mục 5.6), tên trường camelCase.
const idText = idParam;
// ID trong body / query: nhận số hoặc chuỗi số, luôn chuyển về chuỗi.
const id = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), idText]).transform(String);
const day = ymdDate;
// Ghi chú: cắt khoảng trắng, chuỗi rỗng -> null.
const note = z.string().trim().max(500).transform((v) => v || null);
// NUMERIC(12,2): tối đa 10 chữ số phần nguyên, 2 chữ số thập phân.
const money = z.number().min(0).max(9_999_999_999.99)
  .refine((v) => Math.round(v * 100) === v * 100, 'Tối đa 2 chữ số thập phân.');
const atLeastOne = (d) => Object.keys(d).length > 0;
const atLeastOneIssue = { message: 'Vui lòng cung cấp ít nhất một trường cần cập nhật.' };

// GET .../current — asOf bỏ trống = hôm nay; includeInactive = 'true' để lấy cả tài khoản không ACTIVE.
export const currentQuerySchema = z.object({
  asOf: day.optional(),
  includeInactive: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
}).strict();

// Lọc lịch sử: ghi đè theo userId (tùy chọn); chính sách chức vụ bắt buộc positionId.
export const userFilterSchema = z.object({ userId: id.optional() }).strict();
export const positionFilterSchema = z.object({ positionId: id }).strict();
export const asOfQuerySchema = z.object({ asOf: day.optional() }).strict();

// ------------------------------------------------------------ ghi đè riêng theo nhân viên
export const shiftRateCreateSchema = z.object({
  userId: id,
  ratePerCa: money,
  dayType: z.enum(['weekday', 'sunday']),
  effectiveDate: day,
  note: note.optional(),
}).strict();

export const shiftRateUpdateSchema = z.object({
  ratePerCa: money.optional(),
  effectiveDate: day.optional(),
  note: note.nullable().optional(),
}).strict().refine(atLeastOne, atLeastOneIssue);

export const allowanceCreateSchema = z.object({
  userId: id,
  amount: money,
  effectiveDate: day,
  note: note.optional(),
}).strict();

export const allowanceUpdateSchema = z.object({
  amount: money.optional(),
  effectiveDate: day.optional(),
  note: note.nullable().optional(),
}).strict().refine(atLeastOne, atLeastOneIssue);

export const attendanceBonusCreateSchema = z.object({
  userId: id,
  bonusAmount: money,
  effectiveDate: day,
  note: note.optional(),
}).strict();

export const attendanceBonusUpdateSchema = z.object({
  bonusAmount: money.optional(),
  effectiveDate: day.optional(),
  note: note.nullable().optional(),
}).strict().refine(atLeastOne, atLeastOneIssue);

// ------------------------------------------------------------ chính sách theo chức vụ
// attendanceBonus = null: thưởng chuyên cần lấy theo kỳ công.
export const positionPolicyCreateSchema = z.object({
  positionId: id,
  weekdayRate: money,
  sundayRate: money,
  allowance: money,
  attendanceBonus: money.nullable().optional().default(null),
  effectiveDate: day,
  note: note.optional(),
}).strict();

export const positionPolicyUpdateSchema = z.object({
  weekdayRate: money.optional(),
  sundayRate: money.optional(),
  allowance: money.optional(),
  attendanceBonus: money.nullable().optional(),
  effectiveDate: day.optional(),
  note: note.nullable().optional(),
}).strict().refine(atLeastOne, atLeastOneIssue);
