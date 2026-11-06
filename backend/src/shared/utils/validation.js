import { AppError } from './app-error.js';

// Parse bằng Zod; sai thì ném 400 VALIDATION_ERROR kèm danh sách trường lỗi theo hợp đồng API.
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
