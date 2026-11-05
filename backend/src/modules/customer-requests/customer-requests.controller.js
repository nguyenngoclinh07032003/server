import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

export function createCustomerRequestsController(service) {
  return {
    create: asyncHandler(async (req, res) => {
      const result = await service.createRequest(req.auth.account.user_id, req.body);
      return success(res, {
        status: 201,
        code: 'REQUEST_CREATED',
        message: 'Tạo yêu cầu sửa chữa thành công.',
        data: result,
      });
    }),

    list: asyncHandler(async (req, res) => {
      const result = await service.listRequests(req.auth.account.user_id, req.query);
      return success(res, {
        code: 'REQUESTS_RETRIEVED',
        message: 'Đã tải danh sách yêu cầu.',
        data: result,
      });
    }),

    detail: asyncHandler(async (req, res) => {
      const result = await service.getRequestDetail(req.auth.account.user_id, req.params.id);
      return success(res, {
        code: 'REQUEST_DETAIL_RETRIEVED',
        message: 'Đã tải chi tiết yêu cầu.',
        data: result,
      });
    }),

    cancel: asyncHandler(async (req, res) => {
      const result = await service.cancelRequest(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        code: 'REQUEST_CANCELLED',
        message: 'Đã hủy yêu cầu sửa chữa thành công.',
        data: result,
      });
    }),

    decideQuotation: asyncHandler(async (req, res) => {
      const result = await service.decideQuotation(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        code: 'QUOTATION_DECIDED',
        message: 'Đã ghi nhận phản hồi báo giá.',
        data: result,
      });
    }),

    submitReview: asyncHandler(async (req, res) => {
      const result = await service.submitReview(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        status: 201,
        code: 'REVIEW_SUBMITTED',
        message: 'Đã gửi đánh giá dịch vụ thành công.',
        data: result,
      });
    }),
  };
}
