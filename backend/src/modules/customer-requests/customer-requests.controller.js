import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Controller app Khách: chỉ lấy user_id từ token rồi gọi service, không tự kiểm tra dữ liệu.
export function createCustomerRequestsController(service) {
  return {
    // Khách đặt đơn sửa chữa mới (201).
    create: asyncHandler(async (req, res) => {
      const result = await service.createRequest(req.auth.account.user_id, req.body);
      return success(res, {
        status: 201,
        code: 'REQUEST_CREATED',
        message: 'Đã tạo đơn sửa chữa.',
        data: result,
      });
    }),

    // Danh sách đơn của chính khách đang đăng nhập.
    list: asyncHandler(async (req, res) => {
      const result = await service.listRequests(req.auth.account.user_id, req.query);
      return success(res, {
        code: 'REQUESTS_RETRIEVED',
        message: 'Đã lấy danh sách đơn.',
        data: result,
      });
    }),

    // Chi tiết một đơn của khách.
    detail: asyncHandler(async (req, res) => {
      const result = await service.getRequestDetail(req.auth.account.user_id, req.params.id);
      return success(res, {
        code: 'REQUEST_DETAIL_RETRIEVED',
        message: 'Đã lấy chi tiết đơn.',
        data: result,
      });
    }),

    // Khách hủy đơn.
    cancel: asyncHandler(async (req, res) => {
      const result = await service.cancelRequest(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        code: 'REQUEST_CANCELLED',
        message: 'Đã hủy đơn sửa chữa.',
        data: result,
      });
    }),

    // Khách duyệt hoặc từ chối báo giá.
    decideQuotation: asyncHandler(async (req, res) => {
      const result = await service.decideQuotation(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        code: 'QUOTATION_DECIDED',
        message: 'Đã ghi nhận phản hồi báo giá.',
        data: result,
      });
    }),

    // Khách gửi đánh giá dịch vụ cho đơn (201).
    submitReview: asyncHandler(async (req, res) => {
      const result = await service.submitReview(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        status: 201,
        code: 'REVIEW_SUBMITTED',
        message: 'Đã gửi đánh giá dịch vụ.',
        data: result,
      });
    }),
  };
}
