// Bọc handler để chuyển lỗi đồng bộ và Promise bị từ chối sang middleware lỗi của Express 4.
export function asyncHandler(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (error) {
      next(error);
    }
  };
}
