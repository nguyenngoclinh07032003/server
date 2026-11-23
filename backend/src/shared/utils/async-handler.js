// Bọc handler để chuyển lỗi đồng bộ và Promise bị từ chối sang middleware lỗi của Express 4.
// Không bọc thì lỗi trong hàm async không tới được error-handler: request treo hoặc server báo lỗi chưa xử lý.
export function asyncHandler(handler) {
  // Trả về hàm (req, res, next) mới mà Express sẽ gọi thay cho handler gốc.
  return async (req, res, next) => {
    // Thử chạy handler gốc và chờ nó xong.
    try {
      // await: đợi handler async chạy xong; nếu nó ném lỗi thì nhảy xuống catch.
      await handler(req, res, next);
    } catch (error) {
      // Chuyển lỗi cho error-handler chung để trả JSON lỗi chuẩn cho app.
      next(error);
    }
  };
}
