import { AppError } from './app-error.js';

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
