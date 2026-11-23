// Mang mã HTTP, mã lỗi nghiệp vụ và chi tiết lỗi để middleware trả phản hồi thống nhất.
// "extends Error": AppError là một loại lỗi JavaScript, ném bằng throw và có stack như lỗi thường.
export class AppError extends Error {
  // status: mã HTTP (400, 401, 403, 404, 409...); code: mã lỗi cho app (vd. 'FORBIDDEN');
  // message: câu mô tả; details: danh sách lỗi từng trường (mặc định mảng rỗng).
  constructor(status,code,message,details=[]) {
    // super(message): gọi hàm tạo của Error để có message + stack; sau đó lưu status, code, details lên object lỗi.
    super(message); this.status=status; this.code=code; this.details=details;
  }
}
