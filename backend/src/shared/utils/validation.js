import { z } from 'zod';
import { AppError } from './app-error.js';
// Câu lỗi mặc định của Zod bằng tiếng Việt (nạp một lần).
import './zod-vi.js';

// ID_PATTERN: định dạng id BIGINT dương (1..19 chữ số, không số 0 đứng đầu). Schema có message riêng dùng chung regex này.
export const ID_PATTERN = /^[1-9]\d{0,18}$/;
// Id trên URL: chuỗi số nguyên dương (BIGINT). Dùng chung cho mọi module (base.service.js parseIds).
export const idParam = z.string().regex(ID_PATTERN, 'ID phải là số nguyên dương hợp lệ.');
// Id trong body JSON: nhận số nguyên dương (không vượt MAX_SAFE_INTEGER để khỏi sai số) hoặc chuỗi số, luôn trả chuỗi.
export const bodyId = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), idParam]).transform(String);
// Thời điểm ISO 8601: có múi giờ (+07:00 / Z) hoặc không.
export const isoDateTime = z.string().datetime({ offset: true }).or(z.string().datetime());
// Ngày YYYY-MM-DD có thật trên lịch.
export const ymdDate = z.string().date('Ngày phải có định dạng YYYY-MM-DD.');
// Phân trang ?page&limit (trải vào z.object): page >= 1 (maxPage nếu có), limit 1..maxLimit, mặc định defaultLimit.
export const pageFields = ({ maxLimit = 100, defaultLimit = 20, maxPage } = {}) => ({
  page: (maxPage ? z.coerce.number().int().min(1).max(maxPage) : z.coerce.number().int().min(1)).default(1),
  limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
});

// Đọc tham số query (?page&status...) theo schema; sai thì 400 'Invalid parameters.' với trường dự phòng 'query'.
// Thay cho parseOrThrow(schema, query ?? {}, 'Invalid parameters.', 'query') lặp ở các service.
export const parseQuery = (schema, query, message = 'Tham số không hợp lệ.') => parseOrThrow(schema, query ?? {}, message, 'query');

// Parse bằng Zod; sai thì ném 400 VALIDATION_ERROR kèm danh sách trường lỗi theo hợp đồng API.
// schema: luật kiểm tra (Zod); input: dữ liệu cần kiểm (req.body, req.query...); message: câu lỗi chung;
// fallbackField: tên trường dùng khi lỗi không gắn với trường cụ thể nào.
export function parseOrThrow(schema, input, message, fallbackField) {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      message,
      parsed.error.issues.map((issue) => ({ field: issue.path.join('.') || fallbackField, message: issue.message })),
    );
  return parsed.data;
}
