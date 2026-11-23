// Lớp lỗi chuẩn để ném lỗi 400 VALIDATION_ERROR khi dữ liệu app gửi lên sai.
import { AppError } from './app-error.js';

// Parse bằng Zod; sai thì ném 400 VALIDATION_ERROR kèm danh sách trường lỗi theo hợp đồng API.
// schema: luật kiểm tra (Zod); input: dữ liệu cần kiểm (req.body, req.query...); message: câu lỗi chung;
// fallbackField: tên trường dùng khi lỗi không gắn với trường cụ thể nào.
export function parseOrThrow(schema, input, message, fallbackField) {
  // safeParse: kiểm tra mà không ném lỗi; trả { success, data } hoặc { success: false, error }.
  const parsed = schema.safeParse(input);
  // Dữ liệu sai -> ném lỗi 400.
  if (!parsed.success)
    throw new AppError(
      // Mã HTTP 400: dữ liệu gửi lên không hợp lệ.
      400,
      // Mã lỗi app dùng để nhận biết lỗi kiểm tra dữ liệu.
      'VALIDATION_ERROR',
      // Câu lỗi chung do nơi gọi truyền vào.
      message,
      // details: mỗi lỗi thành { field, message }; path.join('.') ghép đường dẫn trường (vd. "items.0.quantity").
      parsed.error.issues.map((issue) => ({ field: issue.path.join('.') || fallbackField, message: issue.message })),
    );
  // Hợp lệ -> trả dữ liệu đã được Zod làm sạch / ép kiểu.
  return parsed.data;
}
