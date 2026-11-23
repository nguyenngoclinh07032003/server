// Bọc handler để chuyển lỗi đồng bộ và Promise bị từ chối sang middleware lỗi của Express 4.
// Không bọc thì lỗi trong hàm async không tới được error-handler: request treo hoặc server báo lỗi chưa xử lý.
export function asyncHandler(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (error) {
      next(error);
    }
  };
}
